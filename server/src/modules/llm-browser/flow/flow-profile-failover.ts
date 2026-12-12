import { fileExists } from '../../../shared/fs/file-exists.js';
import path from 'node:path';
import { isFlowDailyQuotaError, isFlowPolicyViolationError, isFlowProfileSwitchError } from './api/flow-api-errors.js';
import type { LlmBrowserResponse, LlmMediaAsset } from '../core/types.js';
import type {
  FlowGenerateImageOptions,
  FlowGenerateImagesViaToolOptions,
  FlowGenerateVideosOptions,
  FlowGenerateVideosResult,
  FlowImageToVideoJob,
  FlowToolVisual,
} from './flow.types.js';
import { AppError } from '../../../shared/http/errors.js';
import { closeChromeProfile } from '../../chrome-profiles/chrome-profile.runner.js';
import { chromeProfilesService } from '../../chrome-profiles/chrome-profiles.service.js';
import type { ChromeProfile } from '../../chrome-profiles/chrome-profiles.types.js';
import { flowBrowserService } from './flow.service.js';
import { emitDetailLog } from '../../video-production/shared/video-log.js';
import { withFlowJobLock } from './flow-job-lock.js';

export interface FlowProfileFailoverOptions {
  startProfileId?: string;
  /** Flow profiles reserved by other concurrent work; never picked or failed over to. */
  excludeProfileIds?: string[];
  /** Collects every Flow profile ID used during failover (for batch cleanup). */
  openedProfileIds?: Set<string>;
  onProfileSwitch?: (from: ChromeProfile, to: ChromeProfile, remainingCount: number) => void;
}

/** What the Flow job makes, i.e. which profile column (LLM Image / LLM Video) must have Flow ticked. */
export type FlowCapability = 'image' | 'video';

/** Profiles with Flow ticked for `capability`, in usageOrder, minus exhausted/reserved ones. */
export function listAvailableFlowProfiles(capability: FlowCapability, exhaustedProfileIds: Set<string>): ChromeProfile[] {
  return chromeProfilesService.listProfilesForLlm(capability, 'flow', { excludeIds: [...exhaustedProfileIds] });
}

function pickStartProfile(
  capability: FlowCapability,
  startProfileId: string | undefined,
  exhausted: Set<string>,
): ChromeProfile {
  const available = listAvailableFlowProfiles(capability, exhausted);
  if (available.length === 0) {
    throw new AppError(
      `No Chrome profile with Flow ticked in LLM ${capability === 'image' ? 'Image' : 'Video'} is available`,
      409,
      'NO_LLM_PROFILE',
    );
  }

  if (startProfileId) {
    const preferred = available.find(profile => profile.id === startProfileId);
    if (preferred) return preferred;
  }

  return available[0];
}

async function resolvePendingVisuals(
  visuals: FlowToolVisual[],
  outputDir: string,
): Promise<FlowToolVisual[]> {
  const pending: FlowToolVisual[] = [];
  for (const visual of visuals) {
    const outputPath = path.join(outputDir, `${visual.name}.jpg`);
    if (await fileExists(outputPath)) continue;
    pending.push(visual);
  }
  return pending;
}

async function collectExistingAssets(
  visuals: FlowToolVisual[],
  outputDir: string,
): Promise<LlmMediaAsset[]> {
  const assets: LlmMediaAsset[] = [];
  for (const visual of visuals) {
    const localPath = path.join(outputDir, `${visual.name}.jpg`);
    if (await fileExists(localPath)) {
      assets.push({ kind: 'image', localPath });
    }
  }
  return assets;
}

/**
 * Generate tool-batch images, switching to the next Flow Chrome profile when
 * daily Flow quota is exhausted. Only retries visuals whose output file is missing.
 */
export function generateImagesViaToolWithFailover(
  visuals: FlowToolVisual[],
  options: FlowGenerateImagesViaToolOptions,
  failoverOpts?: FlowProfileFailoverOptions,
): Promise<LlmBrowserResponse> {
  return withFlowJobLock('flow images', () => generateImagesViaToolWithFailoverUnlocked(visuals, options, failoverOpts));
}

async function generateImagesViaToolWithFailoverUnlocked(
  visuals: FlowToolVisual[],
  options: FlowGenerateImagesViaToolOptions,
  failoverOpts?: FlowProfileFailoverOptions,
): Promise<LlmBrowserResponse> {
  if (visuals.length === 0) {
    throw new AppError('generateImagesViaToolWithFailover requires at least one visual', 400, 'INVALID_INPUT');
  }

  const outputDir = path.resolve(options.outputDir);
  const exhausted = new Set<string>(failoverOpts?.excludeProfileIds ?? []);
  let profile = pickStartProfile('image', failoverOpts?.startProfileId, exhausted);
  const startedAt = Date.now();
  const triedNames: string[] = [];

  while (true) {
    const pending = await resolvePendingVisuals(visuals, outputDir);
    if (pending.length === 0) {
      const mediaAssets = await collectExistingAssets(visuals, outputDir);
      return {
        provider: 'flow',
        content: '',
        codeBlocks: [],
        elapsedMs: Date.now() - startedAt,
        mediaAssets,
      };
    }

    failoverOpts?.openedProfileIds?.add(profile.id);

    emitDetailLog(
      `[flow-quota] using profile ${profile.name} (${profile.id}), ${pending.length} image(s) remaining`,
    );

    try {
      const response = await flowBrowserService.generateImagesViaTool(profile.id, pending, options);
      const mediaAssets = await collectExistingAssets(visuals, outputDir);
      return {
        ...response,
        elapsedMs: Date.now() - startedAt,
        mediaAssets: mediaAssets.length > 0 ? mediaAssets : response.mediaAssets,
      };
    } catch (err) {
      if (isFlowPolicyViolationError(err)) {
        console.warn(`[flow-policy] profile ${profile.name}: policy violation — closing, no profile switch`);
        await closeChromeProfile(profile.id).catch(() => undefined);
        throw err;
      }

      if (!isFlowProfileSwitchError(err)) {
        throw err;
      }

      const reason = isFlowDailyQuotaError(err) ? 'daily quota exhausted' : 'browser tile error';
      console.warn(`[flow-quota] profile ${profile.name} ${reason} — switching profile`);
      if (isFlowDailyQuotaError(err)) {
        chromeProfilesService.markFlowProfileLimited(profile.id);
      }
      exhausted.add(profile.id);
      triedNames.push(profile.name);

      await closeChromeProfile(profile.id).catch(() => undefined);

      const nextProfiles = listAvailableFlowProfiles('image', exhausted);
      if (nextProfiles.length === 0) {
        const stillMissing = (await resolvePendingVisuals(visuals, outputDir)).map(v => v.name);
        console.error(
          `[flow-quota] all Flow profiles exhausted, missing: ${stillMissing.join(', ') || '(none)'}`,
        );
        throw new AppError(
          `Flow profile failover exhausted on all Flow profiles (${triedNames.join(', ')}). ` +
            `Missing images: ${stillMissing.join(', ') || '(none)'}`,
          isFlowDailyQuotaError(err) ? 429 : 502,
          isFlowDailyQuotaError(err) ? 'FLOW_DAILY_QUOTA_EXHAUSTED' : 'FLOW_BROWSER_TILE_ERROR',
        );
      }

      const from = profile;
      profile = nextProfiles[0];
      const remaining = (await resolvePendingVisuals(visuals, outputDir)).length;
      emitDetailLog(
        `[flow-quota] switching to profile ${profile.name}, ${remaining} image(s) remaining`,
      );
      failoverOpts?.onProfileSwitch?.(from, profile, remaining);
    }
  }
}

/**
 * Generate a single Flow image with Flow-profile failover on daily quota exhaustion.
 */
export function generateImageWithFailover(
  prompt: string,
  options?: FlowGenerateImageOptions,
  failoverOpts?: FlowProfileFailoverOptions,
): Promise<LlmBrowserResponse> {
  return withFlowJobLock('flow image', () => generateImageWithFailoverUnlocked(prompt, options, failoverOpts));
}

async function generateImageWithFailoverUnlocked(
  prompt: string,
  options?: FlowGenerateImageOptions,
  failoverOpts?: FlowProfileFailoverOptions,
): Promise<LlmBrowserResponse> {
  const exhausted = new Set<string>();
  let profile = pickStartProfile('image', failoverOpts?.startProfileId, exhausted);
  const triedNames: string[] = [];
  const startedAt = Date.now();

  while (true) {
    failoverOpts?.openedProfileIds?.add(profile.id);

    emitDetailLog(`[flow-quota] using profile ${profile.name} (${profile.id}) for single image`);

    try {
      const response = await flowBrowserService.generateImage(profile.id, prompt, options);
      return {
        ...response,
        elapsedMs: Date.now() - startedAt,
      };
    } catch (err) {
      if (isFlowPolicyViolationError(err)) {
        console.warn(`[flow-policy] profile ${profile.name}: policy violation — closing, no profile switch`);
        await closeChromeProfile(profile.id).catch(() => undefined);
        throw err;
      }

      if (!isFlowProfileSwitchError(err)) {
        throw err;
      }

      const reason = isFlowDailyQuotaError(err) ? 'daily quota exhausted' : 'browser tile error';
      console.warn(`[flow-quota] profile ${profile.name} ${reason} — switching profile`);
      if (isFlowDailyQuotaError(err)) {
        chromeProfilesService.markFlowProfileLimited(profile.id);
      }
      exhausted.add(profile.id);
      triedNames.push(profile.name);

      await closeChromeProfile(profile.id).catch(() => undefined);

      const nextProfiles = listAvailableFlowProfiles('image', exhausted);
      if (nextProfiles.length === 0) {
        console.error(`[flow-quota] all Flow profiles exhausted: ${triedNames.join(', ')}`);
        throw new AppError(
          `Flow profile failover exhausted on all Flow profiles (${triedNames.join(', ')})`,
          isFlowDailyQuotaError(err) ? 429 : 502,
          isFlowDailyQuotaError(err) ? 'FLOW_DAILY_QUOTA_EXHAUSTED' : 'FLOW_BROWSER_TILE_ERROR',
        );
      }

      const from = profile;
      profile = nextProfiles[0];
      emitDetailLog(`[flow-quota] switching to profile ${profile.name}, 1 image remaining`);
      failoverOpts?.onProfileSwitch?.(from, profile, 1);
    }
  }
}

/**
 * Generate image-to-video clips, switching to the next Flow Chrome profile when daily
 * Flow quota is exhausted. Only retries jobs whose clip is missing and that Flow did not reject.
 */
export function generateVideosFromImagesWithFailover(
  jobs: FlowImageToVideoJob[],
  options: FlowGenerateVideosOptions,
  failoverOpts?: FlowProfileFailoverOptions,
): Promise<FlowGenerateVideosResult> {
  return withFlowJobLock('flow clips', () => generateVideosFromImagesWithFailoverUnlocked(jobs, options, failoverOpts));
}

async function generateVideosFromImagesWithFailoverUnlocked(
  jobs: FlowImageToVideoJob[],
  options: FlowGenerateVideosOptions,
  failoverOpts?: FlowProfileFailoverOptions,
): Promise<FlowGenerateVideosResult> {
  if (jobs.length === 0) {
    throw new AppError('generateVideosFromImagesWithFailover requires at least one job', 400, 'INVALID_INPUT');
  }

  const outputDir = path.resolve(options.outputDir);
  const exhausted = new Set<string>(failoverOpts?.excludeProfileIds ?? []);
  let profile = pickStartProfile('video', failoverOpts?.startProfileId, exhausted);
  const triedNames: string[] = [];
  const failed = new Map<string, string>();

  const pendingJobs = async (): Promise<FlowImageToVideoJob[]> => {
    const pending: FlowImageToVideoJob[] = [];
    for (const job of jobs) {
      if (failed.has(job.name)) continue;
      if (await fileExists(path.join(outputDir, `${job.name}.mp4`))) continue;
      pending.push(job);
    }
    return pending;
  };
  const finish = async (): Promise<FlowGenerateVideosResult> => {
    const savedNames: string[] = [];
    for (const job of jobs) {
      if (await fileExists(path.join(outputDir, `${job.name}.mp4`))) savedNames.push(job.name);
    }
    return { savedNames, failed: [...failed].map(([name, reason]) => ({ name, reason })) };
  };

  while (true) {
    const pending = await pendingJobs();
    if (pending.length === 0) return finish();

    failoverOpts?.openedProfileIds?.add(profile.id);
    emitDetailLog(`[flow-quota] using profile ${profile.name} (${profile.id}), ${pending.length} video(s) remaining`);

    try {
      const response = await flowBrowserService.generateVideosFromImages(profile.id, pending, options);
      for (const entry of response.failed) failed.set(entry.name, entry.reason);
      return finish();
    } catch (err) {
      if (isFlowPolicyViolationError(err) || !isFlowProfileSwitchError(err)) throw err;

      console.warn(`[flow-quota] profile ${profile.name} video generation blocked — switching profile`);
      if (isFlowDailyQuotaError(err)) {
        chromeProfilesService.markFlowProfileLimited(profile.id);
      }
      exhausted.add(profile.id);
      triedNames.push(profile.name);
      await closeChromeProfile(profile.id).catch(() => undefined);

      const nextProfiles = listAvailableFlowProfiles('video', exhausted);
      if (nextProfiles.length === 0) {
        const stillMissing = (await pendingJobs()).map(job => job.name);
        throw new AppError(
          `Flow profile failover exhausted on all Flow profiles (${triedNames.join(', ')}). ` +
            `Missing videos: ${stillMissing.join(', ') || '(none)'}`,
          isFlowDailyQuotaError(err) ? 429 : 502,
          isFlowDailyQuotaError(err) ? 'FLOW_DAILY_QUOTA_EXHAUSTED' : 'FLOW_BROWSER_TILE_ERROR',
        );
      }

      const from = profile;
      profile = nextProfiles[0];
      failoverOpts?.onProfileSwitch?.(from, profile, (await pendingJobs()).length);
    }
  }
}
