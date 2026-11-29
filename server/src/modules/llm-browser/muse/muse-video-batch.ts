import type { Page } from 'playwright';
import path from 'node:path';
import { randomDelay } from '../../../infrastructure/browser/human-interaction.js';
import { errorMessage } from '../../../shared/error-message.js';
import { fileExists } from '../../../shared/fs/file-exists.js';
import { AppError, isAppError } from '../../../shared/http/errors.js';
import {
  closeChromeProfiles,
  getChromeProfilePage,
  openChromeProfile,
} from '../../chrome-profiles/chrome-profile.runner.js';
import { chromeProfilesService } from '../../chrome-profiles/chrome-profiles.service.js';
import type { ChromeProfile } from '../../chrome-profiles/chrome-profiles.types.js';
import { getMuseBrowserHandler } from '../core/registry.js';
import { MUSE_BASE_URL } from './muse.config.js';
import { museBrowserService } from './muse.service.js';

/** One clip: animate `imagePath` with `prompt`, saved as `${name}.mp4` in the batch's output folder. */
export interface MuseImageToVideoJob {
  name: string;
  imagePath: string;
  prompt: string;
  /** Clip length in seconds; Muse makes 3–10 s (clamped). */
  lengthSec?: number;
}

export interface MuseGenerateVideosResult {
  savedNames: string[];
  /** Clips Muse could not make; those scenes keep their image. */
  failed: { name: string; reason: string }[];
}

export interface MuseGenerateVideosOptions {
  outputDir: string;
  /** Tries per clip, each in a new side chat. Default 2. */
  maxAttempts?: number;
  onLog?: (msg: string) => void;
  /** After each clip, saved or failed. */
  onProgress?: (done: number, total: number, name: string, ok: boolean) => void;
}

interface MuseVideoWorker {
  label: string;
  profileId: string;
  page: Page;
}

/** Muse's video service is down: wait this long (times the try) before handing the clip out again. */
const SERVICE_DOWN_WAIT_MS = 60_000;
/** Wait before a failed clip is handed out again. */
const RETRY_DELAY_MS = 5_000;
/** Profiles start a little apart so their side chats are not created in the same second. */
const PROFILE_START_GAP_MS: [number, number] = [2_000, 5_000];

/**
 * Animate scene images into clips with Muse, all at once: every Chrome profile with Muse ticked in LLM Video
 * opens one window, and each window takes the next clip from a shared queue (a new side chat per clip).
 * A failed clip goes back to the queue until it has used `maxAttempts`; a profile that is not logged into
 * muse.ai drops out and its clip goes back too. Clips already on disk are skipped. When Muse's video service
 * stays down for a clip's last try, the clips still waiting are not tried: they keep their image.
 */
export async function generateVideosFromImagesWithMuse(
  jobs: MuseImageToVideoJob[],
  options: MuseGenerateVideosOptions,
): Promise<MuseGenerateVideosResult> {
  const log = options.onLog ?? ((msg: string) => console.log(msg));
  const outputDir = path.resolve(options.outputDir);
  const profiles = chromeProfilesService.listProfilesForLlm('video', 'muse');
  if (profiles.length === 0) {
    throw new AppError(
      'No Chrome profile has Muse selected in LLM Video. Tick it on the Chrome profiles screen for a profile logged into muse.ai.',
      409,
      'NO_LLM_PROFILE',
    );
  }
  const maxAttempts = Math.max(1, options.maxAttempts ?? 2);

  const failed: { name: string; reason: string }[] = [];
  let done = 0;
  const finish = (job: MuseImageToVideoJob, ok: boolean, reason?: string): void => {
    if (!ok) failed.push({ name: job.name, reason: reason ?? 'failed' });
    done += 1;
    try {
      options.onProgress?.(done, jobs.length, job.name, ok);
    } catch (err) {
      log(`[muse] onProgress failed: ${errorMessage(err)}`);
    }
  };

  const queue: number[] = [];
  for (const [index, job] of jobs.entries()) {
    if (await fileExists(path.join(outputDir, `${job.name}.mp4`))) done += 1;
    else queue.push(index);
  }
  const attempts = jobs.map(() => 0);
  const loggedOut = new Set<string>();
  const openedProfileIds = new Set<string>();
  let serviceDownUntil = 0;
  let serviceDown: string | undefined;
  let savedCount = 0;

  const runWorker = async (worker: MuseVideoWorker): Promise<void> => {
    for (;;) {
      if (loggedOut.has(worker.profileId) || serviceDown) return;
      const index = queue.shift();
      if (index === undefined) return;
      const job = jobs[index]!;

      const waitMs = serviceDownUntil - Date.now();
      if (waitMs > 0) {
        log(`[muse] ${worker.label}: Muse video service is down - waiting ${Math.round(waitMs / 1000)}s before ${job.name}`);
        await new Promise(resolve => setTimeout(resolve, waitMs));
        if (serviceDown) {
          queue.unshift(index);
          return;
        }
      }

      attempts[index]! += 1;
      log(`[muse] ${worker.label} → clip ${job.name} (try ${attempts[index]}/${maxAttempts}, ${queue.length} waiting)`);
      try {
        await museBrowserService.generateVideoOnPage(worker.page, job.prompt, {
          referenceImagePaths: [job.imagePath],
          durationSeconds: job.lengthSec,
          outputDir,
          fileName: job.name,
        });
        savedCount += 1;
        log(`[muse] ${worker.label}: clip ${job.name} saved`);
        finish(job, true);
      } catch (err) {
        const reason = errorMessage(err);
        if (isAppError(err) && err.code === 'MUSE_NOT_LOGGED_IN') {
          loggedOut.add(worker.profileId);
          attempts[index]! -= 1;
          queue.unshift(index);
          log(`[muse] ${worker.label} is not logged into muse.ai - it stops, ${job.name} goes back to the queue`);
          return;
        }
        const isServiceDown = isAppError(err) && err.code === 'MUSE_SERVICE_UNAVAILABLE';
        if (attempts[index]! < maxAttempts) {
          log(`[muse] ${job.name} try ${attempts[index]}/${maxAttempts} failed → back to the queue (${reason})`);
          if (isServiceDown) {
            serviceDownUntil = Math.max(serviceDownUntil, Date.now() + SERVICE_DOWN_WAIT_MS * attempts[index]!);
          } else {
            await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS));
          }
          queue.push(index);
          continue;
        }
        log(`[muse] ${job.name} failed after ${maxAttempts} tries: ${reason}`);
        finish(job, false, reason);
        if (isServiceDown && !serviceDown) {
          serviceDown = `Muse video service unavailable: ${reason}`;
          log(`[muse] video service is down - the remaining clips keep their image`);
        }
      }
    }
  };

  /** Open one window on a profile; it starts working as soon as its Muse side chat is ready. */
  const startProfile = async (profile: ChromeProfile): Promise<void> => {
    if (queue.length === 0 || serviceDown) return;
    const label = profile.name;
    try {
      log(`[muse] Opening Chrome profile ${profile.name} (1 tab)`);
      await openChromeProfile(profile.id, profile.userDataDir, { background: true, startUrl: MUSE_BASE_URL, gpu: true });
      openedProfileIds.add(profile.id);
      const page = await getChromeProfilePage(profile.id);
      await getMuseBrowserHandler().open(page);
      await runWorker({ label, profileId: profile.id, page });
    } catch (err) {
      if (isAppError(err) && err.code === 'MUSE_NOT_LOGGED_IN') loggedOut.add(profile.id);
      log(`[muse] Profile ${label} stopped: ${errorMessage(err)}`);
    }
  };

  try {
    // One window per Muse profile, no more windows than clips.
    const runs = profiles.slice(0, queue.length).map(async (profile, profileIndex) => {
      if (profileIndex > 0) {
        await randomDelay(PROFILE_START_GAP_MS[0] * profileIndex, PROFILE_START_GAP_MS[1] * profileIndex);
      }
      await startProfile(profile);
    });
    await Promise.all(runs);

    // Clips still queued: the service went down, or every profile dropped out before they could run.
    const leftReason = serviceDown ?? 'No Muse profile logged into muse.ai was left to run it';
    for (const index of queue.splice(0)) finish(jobs[index]!, false, leftReason);
    if (savedCount === 0 && loggedOut.size > 0 && loggedOut.size === openedProfileIds.size && !serviceDown) {
      throw new AppError('No Muse Chrome profile is logged into muse.ai', 401, 'MUSE_NOT_LOGGED_IN');
    }
    log(`[muse] video batch done: ${savedCount} saved, ${failed.length} failed`);
  } finally {
    await closeChromeProfiles([...openedProfileIds]).catch(() => undefined);
  }

  const savedNames: string[] = [];
  for (const job of jobs) {
    if (await fileExists(path.join(outputDir, `${job.name}.mp4`))) savedNames.push(job.name);
  }
  return { savedNames, failed };
}
