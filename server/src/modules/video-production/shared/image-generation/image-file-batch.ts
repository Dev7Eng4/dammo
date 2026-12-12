import fs from 'node:fs/promises';
import path from 'node:path';
import { resizeImageFileInPlaceToFit } from '../../../../infrastructure/ffmpeg/image-resize.js';
import { errorMessage } from '../../../../shared/error-message.js';
import { fileExists } from '../../../../shared/fs/file-exists.js';
import { closeChromeProfiles } from '../../../chrome-profiles/chrome-profile.runner.js';
import { chromeProfilesService } from '../../../chrome-profiles/chrome-profiles.service.js';
import type { MediaBrowserProvider } from '../../../llm-browser/core/types.js';
import { withFlowJobLock } from '../../../llm-browser/flow/flow-job-lock.js';
import { generateImagesViaToolWithFailover } from '../../../llm-browser/flow/flow-profile-failover.js';
import { META_IMAGE_HEIGHT, META_IMAGE_WIDTH } from '../../../llm-browser/meta/meta-media.js';
import { metaBrowserService } from '../../../llm-browser/meta/meta.service.js';
import type { MetaConcurrencyMode } from '../../../llm-browser/meta/meta.types.js';
import { generateImagesWithMuse } from '../../../llm-browser/muse/muse-image-batch.js';
import { AI_FLOW_TOOL_BATCH_SIZE } from '../ai-video/ai-video.constants.js';
import { runFlowImageGenerations } from '../thumbnail/hero-image.js';
import { emitDetailLog } from '../video-log.js';

const FLOW_TOOL_TIMEOUT_MS = 300_000;

/** One image to make, saved as `${outputDir}/${id}.jpg`. */
export interface ImageFileJob {
  /** File basename (no extension) and progress key, e.g. `scene-001`. */
  id: string;
  prompt: string;
  outputDir: string;
  referenceImagePaths?: string[];
}

export type ImageFileJobStatus = 'generating' | 'done' | 'failed';

export interface GenerateImageFilesOptions {
  provider: MediaBrowserProvider;
  /** Meta: several tabs and profiles at once (`batch`) or one tab (`single`). Default `single`. */
  metaConcurrency?: MetaConcurrencyMode;
  /** Flow profiles reserved by other work running at the same time. */
  excludeFlowProfileIds?: string[];
  onLog?: (msg: string) => void;
  /** Called when a job starts, and when its file is saved or it has failed for good. */
  onJobProgress?: (jobId: string, status: ImageFileJobStatus) => void;
}

export interface GenerateImageFilesResult {
  /** Ids whose file exists after the run. */
  saved: string[];
  /** Ids with no file after the run. */
  failed: string[];
}

export function imageFileJobPath(job: ImageFileJob): string {
  return path.join(job.outputDir, `${job.id}.jpg`);
}

/** Scene images are 16:9; Flow saves its native size, Meta and Muse already fit this. */
async function fitToSceneSize(filePath: string, log: (msg: string) => void): Promise<void> {
  try {
    await resizeImageFileInPlaceToFit(filePath, META_IMAGE_WIDTH, META_IMAGE_HEIGHT);
  } catch (err) {
    log(`[image-batch] ${path.basename(filePath)}: resize to ${META_IMAGE_WIDTH}x${META_IMAGE_HEIGHT} failed, keeping original — ${errorMessage(err)}`);
  }
}

function groupByOutputDir(jobs: ImageFileJob[]): Map<string, ImageFileJob[]> {
  const groups = new Map<string, ImageFileJob[]>();
  for (const job of jobs) groups.set(job.outputDir, [...(groups.get(job.outputDir) ?? []), job]);
  return groups;
}

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

/**
 * Flow: jobs without reference images go through the Flow tool in batches (with profile failover);
 * the tool cannot take local files, so jobs with references are made one at a time through the Flow UI.
 */
async function runFlow(jobs: ImageFileJob[], options: GenerateImageFilesOptions, log: (msg: string) => void): Promise<void> {
  const report = options.onJobProgress ?? (() => undefined);
  const excludeIds = options.excludeFlowProfileIds ?? [];
  const mains = chromeProfilesService.listProfilesForLlm('image', 'flow', { excludeIds });
  log(`[image-batch] Flow profile(s): ${mains.map(profile => profile.name).join(', ')}`);

  const plain = jobs.filter(job => !job.referenceImagePaths?.length);
  const referenced = jobs.filter(job => job.referenceImagePaths?.length);
  try {
    for (const [outputDir, group] of groupByOutputDir(plain)) {
      const batches = chunk(group, AI_FLOW_TOOL_BATCH_SIZE);
      for (const [batchIndex, batch] of batches.entries()) {
        for (const job of batch) report(job.id, 'generating');
        try {
          await generateImagesViaToolWithFailover(
            batch.map(job => ({ name: job.id, prompt: job.prompt })),
            {
              outputDir,
              timeoutMs: FLOW_TOOL_TIMEOUT_MS,
              onImageSaved: async saved => {
                await fitToSceneSize(saved.outputPath, log);
                report(saved.name, 'done');
              },
            },
            {
              excludeProfileIds: excludeIds,
              onProfileSwitch: (from, to, remaining) =>
                log(`[image-batch] Flow quota exhausted on ${from.name}, switching to ${to.name} (${remaining} image(s) remaining)`),
            },
          );
        } catch (err) {
          log(`[image-batch] Flow batch ${batchIndex + 1}/${batches.length} failed: ${errorMessage(err)}`);
        }
      }
    }

    if (referenced.length > 0) {
      log(`[image-batch] ${referenced.length} image(s) with reference images → Flow one at a time (the batch tool cannot take local files)`);
    }
    for (const job of referenced) {
      report(job.id, 'generating');
      try {
        const [result] = await runFlowImageGenerations(job.outputDir, [
          {
            prompt: job.prompt,
            fileName: `${job.id}.jpg`,
            referenceImagePaths: job.referenceImagePaths,
            logPrefix: `[image-batch] ${job.id}`,
          },
        ]);
        if (result) {
          await fitToSceneSize(result.imagePath, log);
          report(job.id, 'done');
        }
      } catch (err) {
        log(`[image-batch] ${job.id}: Flow image with references failed — ${errorMessage(err)}`);
      }
    }
  } finally {
    await closeChromeProfiles(mains.map(profile => profile.id));
  }
}

async function runMeta(jobs: ImageFileJob[], options: GenerateImageFilesOptions, log: (msg: string) => void): Promise<void> {
  await metaBrowserService.generateMediaBatch(
    jobs.map(job => ({
      id: job.id,
      prompt: job.prompt,
      outputDir: job.outputDir,
      fileName: `${job.id}.jpg`,
      mediaKind: 'image' as const,
      ...(job.referenceImagePaths?.length ? { referenceImagePaths: job.referenceImagePaths } : {}),
    })),
    {
      concurrency: options.metaConcurrency ?? 'single',
      onLog: log,
      onJobProgress: ({ jobId, status }) => options.onJobProgress?.(jobId, status),
    },
  );
}

async function runMuse(jobs: ImageFileJob[], options: GenerateImageFilesOptions, log: (msg: string) => void): Promise<void> {
  await generateImagesWithMuse(
    jobs.map(job => ({
      id: job.id,
      prompt: job.prompt,
      outputDir: job.outputDir,
      fileName: `${job.id}.jpg`,
      ...(job.referenceImagePaths?.length ? { referenceImagePaths: job.referenceImagePaths } : {}),
    })),
    {
      onLog: log,
      onJobProgress: ({ jobId, status }) => options.onJobProgress?.(jobId, status),
    },
  );
}

/**
 * The one place that makes a set of image files with Flow, Meta or Muse. Best effort: a job that
 * fails is reported in `failed` (and through `onJobProgress`) instead of throwing; only a setup error
 * (no Chrome profile for the provider, …) throws. Success is decided by the file being on disk.
 */
export async function generateImageFiles(
  jobs: ImageFileJob[],
  options: GenerateImageFilesOptions,
): Promise<GenerateImageFilesResult> {
  if (jobs.length === 0) return { saved: [], failed: [] };
  const log = (msg: string) => emitDetailLog(msg, options.onLog);
  for (const outputDir of new Set(jobs.map(job => job.outputDir))) await fs.mkdir(outputDir, { recursive: true });

  if (options.provider === 'meta') await runMeta(jobs, options, log);
  else if (options.provider === 'muse') await runMuse(jobs, options, log);
  else await withFlowJobLock('flow image batch', () => runFlow(jobs, options, log));

  const saved: string[] = [];
  const failed: string[] = [];
  for (const job of jobs) {
    if (await fileExists(imageFileJobPath(job))) {
      saved.push(job.id);
    } else {
      failed.push(job.id);
      // Flow does not report failures itself; Meta / Muse already did.
      if (options.provider === 'flow') options.onJobProgress?.(job.id, 'failed');
    }
  }
  return { saved, failed };
}
