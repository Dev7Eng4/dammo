import { sceneFileBaseName } from './ai-video-scene-files.js';
import { fileExists } from '../../../../shared/fs/file-exists.js';
import { errorMessage } from '../../../../shared/error-message.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from '../../../../shared/http/errors.js';
import { promptsSettingsService } from '../../../prompts/prompts-settings.service.js';
import { generateImageFiles } from '../image-generation/image-file-batch.js';
import { resolveSlideClipCachePath } from '../slideshow/slideshow-clip-renderer.js';
import { resolveCharacterReferenceImagePaths } from './ai-video-character-references.js';
import { CHANNEL_MASCOT_CHARACTER_ID, resolveChannelMascotImagePath } from './ai-video-channel-mascots.js';
import { scenePromptShowsMascot } from './ai-video-mascot-profile.js';
import { resolveChannelMascotRole } from './ai-video-mascot-role.js';
import { AiClipPrebakePool } from './ai-video-clip-prebake.js';
import {
  AI_MASCOT_IMAGE_PROMPT_PREFIX,
  AI_MASCOT_STYLE_ONLY_PROMPT_PREFIX,
  AI_SCENE_MAX_REFERENCE_IMAGES,
  AI_SLIDES_DIRNAME,
} from './ai-video.constants.js';
import { persistAiScenePromptsFile } from './ai-video-scene-prompts-store.js';
import { stripSubtitleSpace } from './ai-video-full-frame.js';
import { buildProvisionalAiSlideSpec, resolveAiSlideRenderOptions } from './ai-video-slide-spec.js';
import { emitDetailLog } from '../video-log.js';
import { attachSceneImagePaths, scenesWithImagePaths } from './ai-video-scene-timing.js';
import { isTitleScene, renderTitleCardImage } from './ai-video-title-card.js';
import type {
  AiVideoScenePrompt,
  GenerateAiSceneSlideImagesInput,
  GenerateAiSceneSlideImagesResult,
  MetaImageConcurrencyMode,
} from './ai-video.types.js';

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp']);
const REGEN_TMP_DIRNAME = '.regen-tmp';

interface SceneVisualJob {
  index: number;
  name: string;
  prompt: string;
  outputPath: string;
  /** New image is written here first. The scene jpg is replaced only after this file exists. */
  writePath?: string;
  referenceIds?: string[];
  /** Local reference images attached to this scene (resolved before generation). */
  referenceImagePaths?: string[];
  /** Set for `title` scenes: rendered locally as a text card instead of an AI image. */
  title?: string;
}

async function listSlideImagePaths(slidesDir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(slidesDir, { withFileTypes: true });
    return entries
      .filter(entry => entry.isFile() && IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase()))
      .map(entry => path.join(slidesDir, entry.name))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  } catch {
    return [];
  }
}

function buildSceneVisualJobs(scenes: AiVideoScenePrompt[], slidesDir: string): SceneVisualJob[] {
  return scenes.map((scene, index) => {
    const name = sceneFileBaseName(index);
    return {
      index,
      name,
      // Saved before the full-frame rule (or edited by hand): never ask the image model for a blank band.
      prompt: stripSubtitleSpace(scene.prompt.trim()),
      outputPath: path.join(slidesDir, `${name}.jpg`),
      ...(scene.references?.length ? { referenceIds: scene.references } : {}),
      ...(isTitleScene(scene) ? { title: scene.title?.trim() ?? '' } : {}),
    };
  });
}

async function unlinkIfExists(filePath: string): Promise<void> {
  try {
    await fs.unlink(filePath);
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? (err as { code?: string }).code : undefined;
    if (code !== 'ENOENT') throw err;
  }
}

async function resolvePendingJobs(
  jobs: SceneVisualJob[],
  forceIndexes?: ReadonlySet<number>,
): Promise<{
  pending: SceneVisualJob[];
  skippedCount: number;
}> {
  const pending: SceneVisualJob[] = [];
  let skippedCount = 0;

  for (const job of jobs) {
    const force = forceIndexes?.has(job.index) === true;
    // Targeted regeneration: only the forced scenes are generated, never other scenes
    // that happen to be missing an image (they stay untouched).
    if (forceIndexes && !force) {
      skippedCount += 1;
      continue;
    }
    if (force) {
      job.writePath = path.join(path.dirname(job.outputPath), REGEN_TMP_DIRNAME, `${job.name}.jpg`);
      await unlinkIfExists(job.writePath);
    }

    if (!force && (await fileExists(job.outputPath))) {
      skippedCount += 1;
      continue;
    }
    if (job.title !== undefined) {
      if (!job.title) {
        throw new AppError(`Title scene ${job.name} has an empty title`, 400, 'AI_SCENE_IMAGE_EMPTY_TITLE');
      }
    } else if (!job.prompt) {
      throw new AppError(`Scene ${job.name} has an empty prompt`, 400, 'AI_SCENE_IMAGE_EMPTY_PROMPT');
    }
    pending.push(job);
  }

  return { pending, skippedCount };
}

function createPrebakeEnqueue(
  workDir: string,
  scenes: AiVideoScenePrompt[],
  audioSpeed: number,
  pool: AiClipPrebakePool | null,
): (jobName: string) => void {
  if (!pool) {
    return () => undefined;
  }

  const enqueued = new Set<string>();

  return (jobName: string) => {
    if (enqueued.has(jobName)) return;
    const match = /^scene-(\d+)$/.exec(jobName);
    const sceneIndex = match ? Number.parseInt(match[1]!, 10) - 1 : -1;
    const scene = scenes[sceneIndex];
    if (!scene) return;

    enqueued.add(jobName);
    pool.enqueueProvisionalSlide(buildProvisionalAiSlideSpec(workDir, scene, jobName, audioSpeed));
  };
}

function clipPrebakeEnabled(input: GenerateAiSceneSlideImagesInput): boolean {
  return input.kenBurns === true && input.audioSpeed != null && Number.isFinite(input.audioSpeed);
}

async function finalizeScenesWithPaths(
  workDir: string,
  youtubeVideoId: string,
  scenes: AiVideoScenePrompt[],
  log: (msg: string) => void,
): Promise<AiVideoScenePrompt[]> {
  const withPaths = await attachSceneImagePaths(scenes, workDir);
  const filePath = await persistAiScenePromptsFile(workDir, youtubeVideoId, withPaths);
  const withImage = scenesWithImagePaths(withPaths).length;
  const missing = withPaths.length - withImage;
  log(
    `[ai-video] Scene prompts updated → ${filePath} (${withImage} with path, ${missing} missing)`,
  );
  return withPaths;
}

async function finishPrebake(pool: AiClipPrebakePool | null): Promise<void> {
  if (!pool) return;
  await pool.drain();
}

function jobWriteDir(job: SceneVisualJob): string {
  return path.dirname(job.writePath ?? job.outputPath);
}

async function renderTitleCardJobs(
  pending: SceneVisualJob[],
  totalScenes: number,
  log: (msg: string) => void,
  onProgress?: GenerateAiSceneSlideImagesInput['onProgress'],
  onImageSaved?: (jobName: string) => void,
): Promise<{ generatedCount: number; failedCount: number }> {
  let generatedCount = 0;
  let failedCount = 0;

  for (const job of pending) {
    onProgress?.({ sceneIndex: job.index + 1, totalScenes, sceneName: job.name, status: 'generating' });
    try {
      await renderTitleCardImage(job.title ?? '', job.writePath ?? job.outputPath, log);
    } catch (err) {
      const reason = errorMessage(err);
      log(`[ai-video] ${job.name}: title card render failed — ${reason}`);
      // Forced jobs are counted by commitForcedSceneImages.
      if (!job.writePath) failedCount += 1;
      continue;
    }
    if (job.writePath) continue;
    generatedCount += 1;
    onImageSaved?.(job.name);
  }

  return { generatedCount, failedCount };
}

/**
 * Resolve each job's reference images: the character ids chosen by the LLM, plus the channel mascot
 * (when set) as the first reference of every scene, with a prompt prefix that points at it.
 */
async function attachSceneReferenceImages(
  workDir: string,
  jobs: SceneVisualJob[],
  mascotImagePath: string | undefined,
  log: (msg: string) => void,
  /** Host / rare mascot (cluster plan): only scenes that list the mascot get it; the rest follow the human cast. */
  mascotHostsOnly = false,
): Promise<void> {
  for (const job of jobs) {
    // The mascot is attached from the channel folder, not looked up in image-references.
    const listsMascot = (job.referenceIds ?? []).includes(CHANNEL_MASCOT_CHARACTER_ID);
    const referenceIds = (job.referenceIds ?? []).filter(id => id !== CHANNEL_MASCOT_CHARACTER_ID);
    const characterPaths = await resolveCharacterReferenceImagePaths(workDir, referenceIds, log);
    if (referenceIds.length > 0 && characterPaths.length === 0) {
      log(`[ai-video] ${job.name}: no reference images resolved — continuing with prompt only`);
    }

    if (mascotImagePath && mascotHostsOnly) {
      if (listsMascot) {
        job.referenceImagePaths = [mascotImagePath, ...characterPaths].slice(0, AI_SCENE_MAX_REFERENCE_IMAGES);
        job.prompt = `${AI_MASCOT_IMAGE_PROMPT_PREFIX}${job.prompt}`;
      } else if (characterPaths.length > 0) {
        job.referenceImagePaths = characterPaths;
      }
    } else if (mascotImagePath) {
      // Scenes without the mascot still get it as reference, only to keep the art style.
      job.referenceImagePaths = [mascotImagePath, ...characterPaths].slice(0, AI_SCENE_MAX_REFERENCE_IMAGES);
      const prefix = scenePromptShowsMascot(job.prompt)
        ? AI_MASCOT_IMAGE_PROMPT_PREFIX
        : AI_MASCOT_STYLE_ONLY_PROMPT_PREFIX;
      job.prompt = `${prefix}${job.prompt}`;
    } else if (characterPaths.length > 0) {
      job.referenceImagePaths = characterPaths;
    }
  }
}

async function deleteCachedClipForScene(
  workDir: string,
  scene: AiVideoScenePrompt,
  sceneName: string,
  audioSpeed: number,
  enableKenBurns: boolean,
): Promise<void> {
  const slide = buildProvisionalAiSlideSpec(workDir, scene, sceneName, audioSpeed);
  if (!(await fileExists(slide.imagePath))) return;
  const clipPath = resolveSlideClipCachePath(slide, {
    ...resolveAiSlideRenderOptions(workDir),
    enableKenBurns,
  });
  await unlinkIfExists(clipPath);
}

async function commitForcedSceneImages(
  workDir: string,
  scenes: AiVideoScenePrompt[],
  jobs: SceneVisualJob[],
  audioSpeed: number,
  enableKenBurns: boolean,
  enqueuePrebake: (jobName: string) => void,
  log: (msg: string) => void,
): Promise<{ generatedCount: number; failedCount: number }> {
  let generatedCount = 0;
  let failedCount = 0;

  for (const job of jobs) {
    const tempPath = job.writePath;
    if (!tempPath) continue;
    if (!(await fileExists(tempPath))) {
      await unlinkIfExists(tempPath);
      failedCount += 1;
      log(`[ai-video] ${job.name}: regeneration failed, kept the existing image`);
      continue;
    }

    const scene = scenes[job.index];
    if (scene) {
      await deleteCachedClipForScene(workDir, scene, job.name, audioSpeed, enableKenBurns);
    }
    await unlinkIfExists(job.outputPath);
    await fs.rename(tempPath, job.outputPath);
    enqueuePrebake(job.name);
    generatedCount += 1;
    log(`[ai-video] ${job.name}: replaced scene image`);
  }

  return { generatedCount, failedCount };
}

export async function generateAiSceneSlideImages(
  input: GenerateAiSceneSlideImagesInput,
): Promise<GenerateAiSceneSlideImagesResult> {
  const log = (msg: string) => emitDetailLog(msg, input.onLog);

  if (input.scenes.length === 0) {
    throw new AppError('No AI scenes available for image generation', 400, 'AI_SCENE_IMAGE_NO_SCENES');
  }

  const slidesDir = path.join(input.workDir, AI_SLIDES_DIRNAME);
  await fs.mkdir(slidesDir, { recursive: true });

  const jobs = buildSceneVisualJobs(input.scenes, slidesDir);
  const forceIndexes =
    input.forceIndexes && input.forceIndexes.length > 0
      ? new Set(input.forceIndexes.filter((index) => Number.isInteger(index) && index >= 0))
      : undefined;
  const { pending, skippedCount } = await resolvePendingJobs(jobs, forceIndexes);

  const kenBurnsPrebake = clipPrebakeEnabled(input);
  const prebakePool = kenBurnsPrebake
    ? new AiClipPrebakePool(input.workDir, { onLog: log, enableKenBurns: true })
    : null;
  const enqueuePrebake = createPrebakeEnqueue(
    input.workDir,
    input.scenes,
    input.audioSpeed ?? 1,
    prebakePool,
  );

  if (!forceIndexes) {
    for (const job of jobs) {
      if (!(await fileExists(job.outputPath))) continue;
      input.onProgress?.({
        sceneIndex: job.index + 1,
        totalScenes: input.scenes.length,
        sceneName: job.name,
        status: 'skipped',
      });
      enqueuePrebake(job.name);
    }
  }

  const imageProvider = promptsSettingsService.get().defaultSceneImageProvider;
  const metaConcurrency: MetaImageConcurrencyMode = input.metaConcurrency ?? 'batch';

  if (pending.length === 0) {
    const imagePaths = await listSlideImagePaths(slidesDir);
    log(`[ai-video] All ${input.scenes.length} scene image(s) already exist → ${slidesDir}`);
    await finishPrebake(prebakePool);
    const scenes = await finalizeScenesWithPaths(
      input.workDir,
      input.youtubeVideoId,
      input.scenes,
      log,
    );
    return {
      slidesDir,
      imagePaths,
      scenes,
      generatedCount: 0,
      skippedCount,
      failedCount: 0,
    };
  }

  const titlePending = pending.filter(job => job.title !== undefined);
  const aiPending = pending.filter(job => job.title === undefined);

  let generatedCount = 0;
  let failedCount = 0;

  if (titlePending.length > 0) {
    log(`[ai-video] Rendering ${titlePending.length} title card(s) locally → ${slidesDir}`);
    const titleResult = await renderTitleCardJobs(
      titlePending,
      input.scenes.length,
      log,
      input.onProgress,
      enqueuePrebake,
    );
    generatedCount += titleResult.generatedCount;
    failedCount += titleResult.failedCount;
  }

  // Only title cards pending: no image provider (and no Chrome profile) is needed.
  if (aiPending.length > 0) {
    const mascotImagePath = await resolveChannelMascotImagePath(input.channelId);
    const mascotHostsOnly = resolveChannelMascotRole(input.channelId) !== 'lead';
    if (mascotImagePath) {
      log(
        mascotHostsOnly
          ? `[ai-video] Channel mascot is host only (cluster plan): attached to scenes that list it → ${mascotImagePath}`
          : `[ai-video] Channel mascot attached as the first reference of every scene (character or style only) → ${mascotImagePath}`,
      );
    }
    await attachSceneReferenceImages(input.workDir, aiPending, mascotImagePath, log, mascotHostsOnly);

    log(
      `[ai-video] Generating ${aiPending.length} scene image(s) via ${imageProvider}` +
        (imageProvider === 'meta' ? ` mode=${metaConcurrency}` : '') +
        ` (${skippedCount} skipped) → ${slidesDir}` +
        (kenBurnsPrebake ? ' (Ken Burns prebake on save, max 4 concurrent)' : ''),
    );

    const byName = new Map(aiPending.map(job => [job.name, job]));
    const sceneProgress = (job: SceneVisualJob, status: 'generating' | 'skipped') =>
      input.onProgress?.({ sceneIndex: job.index + 1, totalScenes: input.scenes.length, sceneName: job.name, status });
    const { saved, failed } = await generateImageFiles(
      aiPending.map(job => ({
        id: job.name,
        prompt: job.prompt,
        outputDir: jobWriteDir(job),
        ...(job.referenceImagePaths?.length ? { referenceImagePaths: job.referenceImagePaths } : {}),
      })),
      {
        provider: imageProvider,
        metaConcurrency,
        onLog: log,
        onJobProgress: (id, status) => {
          const job = byName.get(id);
          if (!job) return;
          if (status === 'generating') sceneProgress(job, 'generating');
          else if (status === 'failed') sceneProgress(job, 'skipped');
          else if (!job.writePath) enqueuePrebake(job.name);
        },
      },
    );
    // Forced jobs are counted by commitForcedSceneImages.
    generatedCount += saved.filter(id => !byName.get(id)?.writePath).length;
    failedCount += failed.filter(id => !byName.get(id)?.writePath).length;
  }

  const forced = pending.filter(job => job.writePath);
  if (forced.length > 0) {
    const committed = await commitForcedSceneImages(
      input.workDir,
      input.scenes,
      forced,
      input.audioSpeed ?? 1,
      input.kenBurns === true,
      enqueuePrebake,
      log,
    );
    generatedCount += committed.generatedCount;
    failedCount += committed.failedCount;
  }

  const imagePaths = await listSlideImagePaths(slidesDir);

  if (imagePaths.length === 0) {
    throw new AppError('AI scene image generation completed but no images were saved', 502, 'AI_SCENE_IMAGE_EMPTY');
  }

  log(
    `[ai-video] Scene images saved → ${slidesDir} ` +
      `(${generatedCount} generated, ${skippedCount} skipped, ${failedCount} failed)`,
  );

  await finishPrebake(prebakePool);

  const scenes = await finalizeScenesWithPaths(
    input.workDir,
    input.youtubeVideoId,
    input.scenes,
    log,
  );

  return {
    slidesDir,
    imagePaths,
    scenes,
    generatedCount,
    skippedCount,
    failedCount,
  };
}
