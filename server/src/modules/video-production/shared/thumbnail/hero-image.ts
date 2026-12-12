import { errorMessage } from '../../../../shared/error-message.js';
import path from 'node:path';
import type { MediaBrowserProvider, LlmBrowserResponse } from '../../../llm-browser/core/types.js';
import { AppError, isAppError } from '../../../../shared/http/errors.js';
import { chromeProfilesService, profileHasLlm } from '../../../chrome-profiles/chrome-profiles.service.js';
import type { ChromeProfile } from '../../../chrome-profiles/chrome-profiles.types.js';
import { FLOW_MAX_RETRIES, runWithFlowRetries, type FlowRetryProgress } from '../../../llm-browser/flow/flow-retry.js';
import {
  isMetaProfileQuotaExhausted,
  isMetaQuotaExhaustedError,
  markMetaProfileQuotaExhausted,
} from '../../../llm-browser/meta/meta-quota.js';
import { metaBrowserService } from '../../../llm-browser/meta/meta.service.js';
import { museBrowserService } from '../../../llm-browser/muse/muse.service.js';
import { promptsSettingsService } from '../../../prompts/prompts-settings.service.js';
import { withFlowJobLock } from '../../../llm-browser/flow/flow-job-lock.js';

export const DEFAULT_HERO_IMAGE_FILENAME = 'background.jpg';
const META_IMAGE_TIMEOUT_MS = 300_000;

export type HeroImageStatus = FlowRetryProgress['status'];
export type HeroImageProgress = FlowRetryProgress;

export interface FlowProfileOptions {
  profileId?: string;
}

export interface FlowImageJob {
  prompt: string;
  fileName: string;
  referenceImagePaths?: string[];
  /** Meta only: keep the downloaded image at its native size. */
  skipResize?: boolean;
  logPrefix?: string;
  failureCode?: string;
  buildFailureMessage?: (reason: string, maxRetries: number) => string;
}

export type BrowserImageJob = FlowImageJob;

export interface RunFlowImageGenerationsOptions extends FlowProfileOptions {
  onProgress?: (progress: HeroImageProgress) => void;
  onJobProgress?: (jobIndex: number, progress: HeroImageProgress) => void;
}

export interface RunBrowserImageGenerationsOptions extends RunFlowImageGenerationsOptions {
  /** Defaults to `promptsSettings.defaultThumbnailProvider`. */
  provider?: MediaBrowserProvider;
}

export interface RunFlowImageGenerationOptions extends FlowProfileOptions {
  fileName?: string;
  referenceImagePaths?: string[];
  skipResize?: boolean;
  onProgress?: (progress: HeroImageProgress) => void;
}

export interface RunBrowserImageGenerationOptions extends RunFlowImageGenerationOptions {
  /** Defaults to `promptsSettings.defaultThumbnailProvider`. */
  provider?: MediaBrowserProvider;
}

export interface FlowImageGenerationResult {
  imagePath: string;
  promptUsed: string;
}

export type BrowserImageGenerationResult = FlowImageGenerationResult;

export function resolveThumbnailImageProvider(provider?: MediaBrowserProvider): MediaBrowserProvider {
  return provider ?? promptsSettingsService.get().defaultThumbnailProvider;
}

export function buildFlowPrompt(mainPrompt: unknown, negativePrompt?: unknown): string {
  const promptText = typeof mainPrompt === 'string' ? mainPrompt.trim() : String(mainPrompt ?? '').trim();
  if (!promptText) {
    throw new AppError('Flow image prompt is empty', 400, 'INVALID_FLOW_PROMPT');
  }

  const negative = typeof negativePrompt === 'string' ? negativePrompt.trim() : '';
  if (negative.length > 0) {
    return `${promptText}\n\nNegative prompt: ${negative}`;
  }

  return promptText;
}

function resolveFlowProfile(options?: FlowProfileOptions): ChromeProfile {
  if (options?.profileId) {
    const profile = chromeProfilesService.getById(options.profileId);
    if (!profileHasLlm(profile, 'image', 'flow')) {
      throw new AppError('Google Flow needs a Chrome profile with Flow ticked in LLM Image', 400, 'LLM_PROFILE_REQUIRED');
    }
    return profile;
  }
  return chromeProfilesService.requireProfileForLlm('image', 'flow');
}

/**
 * Chrome profiles to try for a Meta image, in order: `preferredId` first when it has Meta ticked, then the
 * other profiles with Meta ticked in LLM Image. Profiles out of Meta quota (cooldown) are left out.
 */
export function listMetaImageProfiles(preferredId?: string): { profiles: ChromeProfile[]; exhausted: ChromeProfile[] } {
  const ticked = chromeProfilesService.listProfilesForLlm('image', 'meta');
  const ordered = preferredId
    ? [...ticked.filter(profile => profile.id === preferredId), ...ticked.filter(profile => profile.id !== preferredId)]
    : ticked;
  return {
    profiles: ordered.filter(profile => !isMetaProfileQuotaExhausted(profile.id)),
    exhausted: ordered.filter(profile => isMetaProfileQuotaExhausted(profile.id)),
  };
}

/**
 * Run one or more Flow single (`generateImage`) jobs in one Chrome session:
 * open profile once → generate sequentially → close once.
 */
export function runFlowImageGenerations(
  outputDir: string,
  jobs: FlowImageJob[],
  options?: RunFlowImageGenerationsOptions,
): Promise<FlowImageGenerationResult[]> {
  return withFlowJobLock('flow hero image', () => runFlowImageGenerationsUnlocked(outputDir, jobs, options));
}

async function runFlowImageGenerationsUnlocked(
  outputDir: string,
  jobs: FlowImageJob[],
  options?: RunFlowImageGenerationsOptions,
): Promise<FlowImageGenerationResult[]> {
  if (jobs.length === 0) {
    throw new AppError('Flow image jobs array is empty', 400, 'INVALID_INPUT');
  }

  const profile = resolveFlowProfile(options);
  const debugScreenshotPath = path.join(outputDir, 'flow-debug.png');
  const results: FlowImageGenerationResult[] = [];

  console.log(
    `[hero-image] Mở Chrome main profile ${profile.name} cho Google Flow (${jobs.length} job(s))...`,
  );

  const openedProfileIds = new Set<string>();

  try {
    for (let jobIndex = 0; jobIndex < jobs.length; jobIndex += 1) {
      const job = jobs[jobIndex]!;
      const promptUsed = buildFlowPrompt(job.prompt);
      const logPrefix = job.logPrefix ?? `[hero-image] job ${jobIndex + 1}/${jobs.length}`;
      const failureCode = job.failureCode ?? 'FLOW_IMAGE_FAILED';

      const { savedPath, response } = await runWithFlowRetries({
        profileId: profile.id,
        profileName: profile.name,
        prompt: promptUsed,
        logPrefix,
        failureCode,
        buildFailureMessage:
          job.buildFailureMessage ??
          (reason => `Flow image generation failed after ${FLOW_MAX_RETRIES} attempts: ${reason}`),
        generateOptions: {
          outputDir,
          fileName: job.fileName,
          ...(job.referenceImagePaths?.length ? { referenceImagePaths: job.referenceImagePaths } : {}),
          debugScreenshotPath,
        },
        onProgress: progress => {
          options?.onProgress?.(progress);
          options?.onJobProgress?.(jobIndex, progress);
        },
        onAttemptFailure: (attempt, reason) => {
          console.warn(`${logPrefix} attempt ${attempt}: generation failed (${reason})`);
        },
        openedProfileIds,
      });

      console.log(`${logPrefix} saved: ${savedPath} (${response.elapsedMs}ms)`);
      results.push({ imagePath: savedPath, promptUsed });
    }

    return results;
  } finally {
    openedProfileIds.add(profile.id);
    await chromeProfilesService.closeProfiles([...openedProfileIds]);
  }
}

export async function runFlowImageGeneration(
  prompt: string,
  outputDir: string,
  options?: RunFlowImageGenerationOptions,
): Promise<FlowImageGenerationResult> {
  const [result] = await runFlowImageGenerations(
    outputDir,
    [
      {
        prompt,
        fileName: options?.fileName ?? DEFAULT_HERO_IMAGE_FILENAME,
        ...(options?.referenceImagePaths?.length
          ? { referenceImagePaths: options.referenceImagePaths }
          : {}),
      },
    ],
    {
      profileId: options?.profileId,
      onProgress: options?.onProgress,
    },
  );

  if (!result) {
    throw new AppError('Flow image generation returned no result', 502, 'FLOW_IMAGE_FAILED');
  }

  return result;
}

/** Meta AI / Muse: one image per call on one Chrome profile, the next profile taking over when needed. */
interface ProfileImageProvider {
  label: string;
  logTag: string;
  defaultFailureCode: string;
  /** Profiles to try, in order (the preferred one first). */
  listProfiles(preferredId?: string): ChromeProfile[];
  generate(profileId: string, prompt: string, job: BrowserImageJob, outputDir: string): Promise<LlmBrowserResponse>;
  /** The profile cannot make images now (out of quota, logged out): move on to the next one. */
  isProfileUnusable(err: unknown, profileId: string): boolean;
}

function withPreferredFirst(profiles: ChromeProfile[], preferredId?: string): ChromeProfile[] {
  if (!preferredId) return profiles;
  const preferred = profiles.find(profile => profile.id === preferredId) ?? chromeProfilesService.getById(preferredId);
  return [preferred, ...profiles.filter(profile => profile.id !== preferredId)];
}

const META_IMAGE_PROVIDER: ProfileImageProvider = {
  label: 'Meta AI',
  logTag: 'meta',
  defaultFailureCode: 'META_IMAGE_FAILED',
  listProfiles: preferredId => {
    const profiles = withPreferredFirst(listMetaImageProfiles(preferredId).profiles, preferredId);
    // No Meta profile set up (or all out of quota): the Flow profile, as before.
    return profiles.length > 0 ? profiles : [resolveFlowProfile()];
  },
  generate: (profileId, prompt, job, outputDir) =>
    metaBrowserService.generateMedia(profileId, prompt, {
      mediaKind: 'image',
      aspectRatio: '16:9',
      outputDir,
      fileName: job.fileName,
      debugScreenshotPath: path.join(outputDir, 'meta-debug.png'),
      timeoutMs: META_IMAGE_TIMEOUT_MS,
      ...(job.referenceImagePaths?.length ? { referenceImagePaths: job.referenceImagePaths } : {}),
      ...(job.skipResize ? { skipResize: true } : {}),
    }),
  isProfileUnusable: (err, profileId) => {
    if (!isMetaQuotaExhaustedError(err)) return false;
    markMetaProfileQuotaExhausted(profileId);
    return true;
  },
};

const MUSE_IMAGE_PROVIDER: ProfileImageProvider = {
  label: 'Muse',
  logTag: 'muse',
  defaultFailureCode: 'MUSE_IMAGE_FAILED',
  listProfiles: preferredId => {
    const profiles = withPreferredFirst(chromeProfilesService.listProfilesForLlm('image', 'muse'), preferredId);
    return profiles.length > 0 ? profiles : [chromeProfilesService.requireProfileForLlm('image', 'muse')];
  },
  generate: (profileId, prompt, job, outputDir) =>
    museBrowserService.generateImage(prompt, {
      profileId,
      outputDir,
      fileName: job.fileName,
      debugScreenshotPath: path.join(outputDir, 'muse-debug.png'),
      ...(job.referenceImagePaths?.length ? { referenceImagePaths: job.referenceImagePaths } : {}),
      ...(job.skipResize ? { skipResize: true } : {}),
    }),
  isProfileUnusable: err => isAppError(err) && err.code === 'MUSE_NOT_LOGGED_IN',
};

async function runProfileImageGenerations(
  provider: ProfileImageProvider,
  outputDir: string,
  jobs: BrowserImageJob[],
  options?: RunBrowserImageGenerationsOptions,
): Promise<BrowserImageGenerationResult[]> {
  const profiles = provider.listProfiles(options?.profileId);
  let profileIndex = 0;
  const opened = new Set<string>();
  const results: BrowserImageGenerationResult[] = [];

  const progressFor = (profile: ChromeProfile): HeroImageProgress => ({
    attempt: 1,
    profileId: profile.id,
    profileName: profile.name,
    status: 'started',
  });
  let progress = progressFor(profiles[0]!);
  console.log(`[hero-image] Mở Chrome profile ${profiles[0]!.name} cho ${provider.label} (${jobs.length} job(s))...`);
  options?.onProgress?.(progress);

  try {
    for (let jobIndex = 0; jobIndex < jobs.length; jobIndex += 1) {
      const job = jobs[jobIndex]!;
      const promptUsed = buildFlowPrompt(job.prompt);
      const logPrefix = job.logPrefix ?? `[hero-image] ${provider.logTag} job ${jobIndex + 1}/${jobs.length}`;
      const failureCode = job.failureCode ?? provider.defaultFailureCode;
      const fail = (reason: string): AppError =>
        new AppError(
          job.buildFailureMessage?.(reason, 1) ?? `${provider.label} image generation failed: ${reason}`,
          502,
          failureCode,
        );

      options?.onJobProgress?.(jobIndex, progress);
      console.log(`${logPrefix}: generating via ${provider.label}...`);

      for (;;) {
        const profile = profiles[profileIndex];
        if (!profile) throw fail(`no usable ${provider.label} Chrome profile left`);
        opened.add(profile.id);
        try {
          const response = await provider.generate(profile.id, promptUsed, job, outputDir);
          const savedPath = response.mediaAssets?.find(asset => asset.localPath)?.localPath;
          if (!savedPath) throw fail('no local image path returned');
          console.log(`${logPrefix} saved: ${savedPath} (${response.elapsedMs}ms)`);
          results.push({ imagePath: savedPath, promptUsed });
          break;
        } catch (err) {
          if (provider.isProfileUnusable(err, profile.id) && profileIndex + 1 < profiles.length) {
            profileIndex += 1;
            const next = profiles[profileIndex]!;
            console.warn(`${logPrefix}: ${profile.name} cannot make ${provider.label} images now (${errorMessage(err)}) → ${next.name}`);
            await chromeProfilesService.closeProfiles([profile.id]);
            opened.delete(profile.id);
            progress = progressFor(next);
            options?.onProgress?.(progress);
            continue;
          }
          if (err instanceof AppError) throw err;
          throw fail(errorMessage(err));
        }
      }
    }
    return results;
  } finally {
    await chromeProfilesService.closeProfiles([...opened]);
  }
}

/**
 * Generate one or more images via the configured thumbnail provider
 * (`defaultThumbnailProvider`: flow | meta | muse).
 */
export async function runBrowserImageGenerations(
  outputDir: string,
  jobs: BrowserImageJob[],
  options?: RunBrowserImageGenerationsOptions,
): Promise<BrowserImageGenerationResult[]> {
  const provider = resolveThumbnailImageProvider(options?.provider);
  if (provider === 'meta') return runProfileImageGenerations(META_IMAGE_PROVIDER, outputDir, jobs, options);
  if (provider === 'muse') return runProfileImageGenerations(MUSE_IMAGE_PROVIDER, outputDir, jobs, options);
  return runFlowImageGenerations(outputDir, jobs, options);
}

export async function runBrowserImageGeneration(
  prompt: string,
  outputDir: string,
  options?: RunBrowserImageGenerationOptions,
): Promise<BrowserImageGenerationResult> {
  const [result] = await runBrowserImageGenerations(
    outputDir,
    [
      {
        prompt,
        fileName: options?.fileName ?? DEFAULT_HERO_IMAGE_FILENAME,
        ...(options?.referenceImagePaths?.length
          ? { referenceImagePaths: options.referenceImagePaths }
          : {}),
        ...(options?.skipResize ? { skipResize: true } : {}),
      },
    ],
    {
      profileId: options?.profileId,
      onProgress: options?.onProgress,
      provider: options?.provider,
    },
  );

  if (!result) {
    throw new AppError('Browser image generation returned no result', 502, 'BROWSER_IMAGE_FAILED');
  }

  return result;
}
