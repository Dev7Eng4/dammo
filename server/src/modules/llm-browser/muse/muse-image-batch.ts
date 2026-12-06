import { errorMessage } from '../../../shared/error-message.js';
import type { Page } from 'playwright';
import { AppError, isAppError } from '../../../shared/http/errors.js';
import { randomDelay } from '../../../infrastructure/browser/human-interaction.js';
import { waitIfOffline } from '../../../shared/net/network-watch.js';
import { appSettingsService } from '../../app-settings/app-settings.service.js';
import {
  closeChromeProfiles,
  createChromeProfileWindow,
  getChromeProfilePage,
} from '../../chrome-profiles/chrome-profile.runner.js';
import { chromeProfilesService } from '../../chrome-profiles/chrome-profiles.service.js';
import type { ChromeProfile } from '../../chrome-profiles/chrome-profiles.types.js';
import { getMuseBrowserHandler } from '../core/registry.js';
import {
  attemptFileName,
  discardFile,
  earliestRestEnd,
  HEDGE_POLL_MS,
  MuseHedge,
  promoteAttemptFile,
  restProfileOnMuseLimit,
  splitRestingMuseProfiles,
  openMuseProfile,
} from './muse-batch-support.js';
import { MUSE_EXTRA_TAB_WAIT_MS } from './muse.config.js';
import { resolveMuseImagePath } from './muse-media.js';
import { museBrowserService } from './muse.service.js';

/** One image to make: saved as `${outputDir}/${fileName}` (always written as .jpg). */
export interface MuseImageBatchJob {
  /** Log / progress key (e.g. scene-001). */
  id: string;
  prompt: string;
  outputDir: string;
  fileName: string;
  referenceImagePaths?: string[];
  aspectRatio?: '16:9' | '3:4';
  skipResize?: boolean;
}

export interface MuseImageBatchJobResult {
  id: string;
  ok: boolean;
  localPath?: string;
  error?: string;
}

export interface MuseImageBatchOptions {
  /** Profiles working at once; the other ticked profiles stand in. Default: the app's Muse setting. */
  profileCount?: number;
  /** Tabs (windows) per Muse profile. Default: the app's Muse setting. */
  tabsPerProfile?: number;
  /** Tries per image, each in a new side chat. Default 3. */
  maxAttempts?: number;
  onLog?: (msg: string) => void;
  onJobProgress?: (progress: { jobId: string; index: number; total: number; status: 'generating' | 'done' | 'failed' }) => void;
}

export interface MuseImageBatchResult {
  results: MuseImageBatchJobResult[];
  generatedCount: number;
  failedCount: number;
}

interface MuseWorker {
  label: string;
  profileId: string;
  page: Page;
}

/** Muse's image service is down: wait this long (times the try) before handing the image out again. */
const SERVICE_DOWN_WAIT_MS = 60_000;
/** Tabs start a little apart so three side chats are not created in the same second. */
const TAB_START_GAP_MS: [number, number] = [2_000, 5_000];
/** An image is copied to another profile only after running this long (a normal one takes about 1–2 min). */
const HEDGE_MIN_MS = 150_000;

/**
 * Make many images with Muse at once: up to `profileCount` Chrome profiles with Muse ticked in LLM Image each
 * open `tabsPerProfile` windows (no more windows than images; the other profiles wait as stand-ins), and each
 * window takes the next image from a shared queue (a new side chat per image). A failed image goes back to the queue, first to a profile that has not failed it yet, until it has
 * used `maxAttempts`.
 *
 * Not the image's fault, so no try is used: a profile that is not logged into muse.ai, or that hits a Muse
 * limit (it then rests, see `muse-limits.ts`, its tabs stop and a stand-in profile opens), and a lost Internet connection (every tab
 * waits until it is back). Profiles still resting from an earlier limit are skipped.
 *
 * Once the queue is empty, idle tabs on other profiles race images that have run far longer than usual
 * ({@link MuseHedge}); the first copy to finish is used.
 */
export async function generateImagesWithMuse(
  jobs: MuseImageBatchJob[],
  options: MuseImageBatchOptions = {},
): Promise<MuseImageBatchResult> {
  const log = options.onLog ?? ((msg: string) => console.log(msg));
  const results: MuseImageBatchJobResult[] = jobs.map(job => ({ id: job.id, ok: false }));
  if (jobs.length === 0) return { results, generatedCount: 0, failedCount: 0 };

  const allProfiles = chromeProfilesService.listProfilesForLlm('image', 'muse');
  if (allProfiles.length === 0) {
    throw new AppError(
      'No Chrome profile has Muse selected in LLM Image. Tick it on the Chrome profiles screen for a profile logged into muse.ai.',
      409,
      'NO_LLM_PROFILE',
    );
  }
  const { ready: profiles, resting } = splitRestingMuseProfiles(allProfiles, 'image', log);
  if (profiles.length === 0) {
    throw new AppError(
      `Every Muse profile is resting after a Muse image limit (the first is back at ${earliestRestEnd(resting)}). ` +
        'Wait, or end a rest on the Chrome profiles screen.',
      429,
      'MUSE_ALL_RESTING',
    );
  }
  const settings = appSettingsService.get();
  const tabsPerProfile = Math.max(1, options.tabsPerProfile ?? settings.museImageTabsPerProfile);
  const profileCount = Math.max(1, options.profileCount ?? settings.museImageProfiles);
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);

  const queue: number[] = jobs.map((_, index) => index);
  const attempts = jobs.map(() => 0);
  const triedBy = jobs.map(() => new Set<string>());
  const settled = jobs.map(() => false);
  /** Profiles whose tabs stopped, and why. */
  const stopped = new Map<string, 'logged-out' | 'resting' | 'failing'>();
  /** Ticked profiles not started yet: one opens when a working profile stops. */
  const standby: ChromeProfile[] = [...profiles];
  const runs: Promise<void>[] = [];
  const openedProfileIds = new Set<string>();
  const hedge = new MuseHedge(HEDGE_MIN_MS);
  let serviceDownUntil = 0;
  let generatedCount = 0;
  let failedCount = 0;
  let pending = jobs.length;
  let batchDone = false;
  let nextCopyId = 0;
  let resolveAllSettled!: () => void;
  const allSettled = new Promise<void>(resolve => {
    resolveAllSettled = resolve;
  });

  const report = (index: number, status: 'generating' | 'done' | 'failed'): void => {
    try {
      options.onJobProgress?.({ jobId: jobs[index]!.id, index: index + 1, total: jobs.length, status });
    } catch (err) {
      log(`[muse] onJobProgress failed: ${errorMessage(err)}`);
    }
  };

  const settle = (index: number, result: MuseImageBatchJobResult): void => {
    if (settled[index]) return;
    settled[index] = true;
    results[index] = result;
    if (result.ok) generatedCount += 1;
    else failedCount += 1;
    report(index, result.ok ? 'done' : 'failed');
    pending -= 1;
    if (pending === 0) resolveAllSettled();
  };

  /** The first waiting image this profile has not failed yet, else the first waiting image. */
  const takeJob = (profileId: string): number | undefined => {
    const fresh = queue.findIndex(index => !triedBy[index]!.has(profileId));
    return queue.splice(fresh >= 0 ? fresh : 0, 1)[0];
  };

  /** One copy of one image on this tab. Returns false when the tab must stop. */
  const runCopy = async (worker: MuseWorker, index: number, isHedge: boolean): Promise<boolean> => {
    const job = jobs[index]!;
    const copyId = (nextCopyId += 1);
    if (!isHedge) attempts[index]! += 1;
    report(index, 'generating');
    hedge.start(copyId, index, worker.profileId);
    let attemptPath: string | undefined;
    try {
      const response = await museBrowserService.generateImageOnPage(worker.page, job.prompt, {
        outputDir: job.outputDir,
        fileName: attemptFileName(job.fileName, copyId),
        aspectRatio: job.aspectRatio,
        skipResize: job.skipResize,
        ...(job.referenceImagePaths?.length ? { referenceImagePaths: job.referenceImagePaths } : {}),
      });
      hedge.end(copyId, true);
      attemptPath = response.mediaAssets?.find(asset => asset.localPath)?.localPath;
      if (batchDone || settled[index] || !attemptPath) {
        // The other copy won: this one is not needed.
        await discardFile(attemptPath);
        return true;
      }
      const finalPath = resolveMuseImagePath({ outputDir: job.outputDir, fileName: job.fileName });
      await promoteAttemptFile(attemptPath, finalPath);
      if (isHedge) log(`[muse] ${worker.label}: ${job.id} - the extra copy finished first`);
      settle(index, { id: job.id, ok: true, localPath: finalPath });
      return true;
    } catch (err) {
      hedge.end(copyId, false);
      await discardFile(attemptPath);
      if (batchDone) return false;
      const reason = errorMessage(err);
      const otherCopyRunning = hedge.copiesOf(index) > 0;
      const giveBack = (): void => {
        // Not the image's fault: back to the front without using a try (unless another copy still runs it).
        if (!isHedge) attempts[index]! -= 1;
        if (!otherCopyRunning && !settled[index]) queue.unshift(index);
      };

      if (isAppError(err) && err.code === 'MUSE_NOT_LOGGED_IN') {
        giveBack();
        stopProfile(worker.profileId, 'logged-out');
        log(`[muse] ${worker.label} is not logged into muse.ai - its tabs stop, ${job.id} goes to another tab`);
        return false;
      }
      if (restProfileOnMuseLimit(worker.profileId, worker.label, 'image', err, log)) {
        giveBack();
        stopProfile(worker.profileId, 'resting');
        return false;
      }
      if (await waitIfOffline(err, log)) {
        giveBack();
        return true;
      }
      if (settled[index]) return true;
      if (otherCopyRunning) {
        // The other copy may still make it: this failure does not count.
        if (!isHedge) attempts[index]! -= 1;
        log(`[muse] ${worker.label}: a copy of ${job.id} failed, the other copy is still running (${reason})`);
        return true;
      }

      triedBy[index]!.add(worker.profileId);
      if (isAppError(err) && err.code === 'MUSE_SERVICE_UNAVAILABLE') {
        serviceDownUntil = Math.max(serviceDownUntil, Date.now() + SERVICE_DOWN_WAIT_MS * Math.max(1, attempts[index]!));
      }
      if (attempts[index]! < maxAttempts) {
        log(`[muse] ${job.id} try ${attempts[index]}/${maxAttempts} failed → back to the queue (${reason})`);
        queue.push(index);
      } else {
        log(`[muse] ${job.id} failed after ${maxAttempts} tries: ${reason}`);
        settle(index, { id: job.id, ok: false, error: reason });
      }
      return true;
    }
  };

  const runWorker = async (worker: MuseWorker): Promise<void> => {
    for (;;) {
      if (batchDone || stopped.has(worker.profileId)) return;
      const index = takeJob(worker.profileId);
      if (index !== undefined) {
        const waitMs = serviceDownUntil - Date.now();
        if (waitMs > 0) {
          log(`[muse] ${worker.label}: Muse service is down - waiting ${Math.round(waitMs / 1000)}s before ${jobs[index]!.id}`);
          await new Promise(resolve => setTimeout(resolve, waitMs));
        }
        log(`[muse] ${worker.label} → ${jobs[index]!.id} (try ${attempts[index]! + 1}/${maxAttempts}, ${queue.length} waiting)`);
        if (!(await runCopy(worker, index, false))) return;
        continue;
      }

      // Queue empty: race an image that is taking far longer than usual, or wait while one still could.
      const isSettled = (i: number) => settled[i]!;
      const pick = hedge.pick(worker.profileId, isSettled);
      if (pick) {
        log(
          `[muse] ${worker.label}: ${jobs[pick.index]!.id} has run ${Math.round(pick.elapsedMs / 1000)}s ` +
            '- starting an extra copy here, the first to finish is used',
        );
        if (!(await runCopy(worker, pick.index, true))) return;
        continue;
      }
      if (!hedge.hasCandidateFor(worker.profileId, isSettled)) return;
      await new Promise(resolve => setTimeout(resolve, HEDGE_POLL_MS));
    }
  };

  /** Windows still to open: no more windows than images. */
  let tabsLeft = jobs.length;

  /** Open a profile's windows; each starts working as soon as its Muse side chat is ready. */
  const startProfile = async (profile: ChromeProfile, tabs: number, delayIndex: number): Promise<void> => {
    if (delayIndex > 0) await randomDelay(TAB_START_GAP_MS[0] * delayIndex, TAB_START_GAP_MS[1] * delayIndex);
    if (queue.length === 0 || batchDone) return;
    log(`[muse] Opening Chrome profile ${profile.name} (${tabs} tab)`);
    try {
      await openMuseProfile(profile, log);
    } catch (err) {
      log(`[muse] Skipping Chrome profile ${profile.name}: ${errorMessage(err)}`);
      stopProfile(profile.id, 'failing', tabs);
      return;
    }
    openedProfileIds.add(profile.id);
    const handler = getMuseBrowserHandler();
    await Promise.all(
      Array.from({ length: tabs }, async (_, tabIndex) => {
        if (tabIndex > 0) await randomDelay(TAB_START_GAP_MS[0] * tabIndex, TAB_START_GAP_MS[1] * tabIndex);
        if (queue.length === 0 || stopped.has(profile.id) || batchDone) return;
        const label = `${profile.name}#${tabIndex + 1}`;
        try {
          const page = tabIndex === 0 ? await getChromeProfilePage(profile.id) : await createChromeProfileWindow(profile.id);
          // A new tab sits on its blank page a moment before loading muse.ai through the VPN.
          if (tabIndex > 0) await new Promise(resolve => setTimeout(resolve, MUSE_EXTRA_TAB_WAIT_MS));
          await handler.open(page);
          await runWorker({ label, profileId: profile.id, page });
        } catch (err) {
          if (isAppError(err) && err.code === 'MUSE_NOT_LOGGED_IN') stopProfile(profile.id, 'logged-out', tabs);
          if (!batchDone) log(`[muse] Tab ${label} stopped: ${errorMessage(err)}`);
        }
      }),
    );
  };

  /** Open the next stand-in profile with `tabs` windows, if images are still waiting. */
  function startNextProfile(tabs: number, delayIndex = 0, standIn = true): boolean {
    if (batchDone || queue.length === 0 || tabs <= 0) return false;
    const profile = standby.shift();
    if (!profile) return false;
    if (standIn) log(`[muse] Stand-in profile ${profile.name} takes over`);
    runs.push(startProfile(profile, tabs, delayIndex));
    return true;
  }

  /** A profile stops for this batch (its tabs end); a stand-in opens with as many windows. */
  function stopProfile(profileId: string, reason: 'logged-out' | 'resting' | 'failing', tabs = tabsPerProfile): void {
    if (stopped.has(profileId)) return;
    stopped.set(profileId, reason);
    startNextProfile(tabs);
  }

  try {
    // Up to `profileCount` profiles, no more windows than images; the rest are stand-ins.
    for (let i = 0; i < profileCount && tabsLeft > 0; i += 1) {
      const tabs = Math.min(tabsPerProfile, tabsLeft);
      if (!startNextProfile(tabs, i, false)) break;
      tabsLeft -= tabs;
    }
    // Stand-ins started while waiting are appended to `runs`, so this waits for them too.
    const allRuns = (async () => {
      for (let i = 0; i < runs.length; i += 1) await runs[i];
    })();
    // Done when every image is settled (a losing copy may still be running: closing its window ends it),
    // or when every tab has stopped.
    await Promise.race([allSettled, allRuns]);
    batchDone = true;

    // Images still unsettled: every tab stopped (not logged in / resting) before they could run.
    for (const [index, job] of jobs.entries()) {
      if (!settled[index]) settle(index, { id: job.id, ok: false, error: 'No Muse profile that can make images was left to run it' });
    }
    queue.splice(0);
    const reasons = [...stopped.values()];
    if (generatedCount === 0 && reasons.length > 0 && [...openedProfileIds].every(id => stopped.has(id))) {
      if (reasons.every(reason => reason === 'logged-out')) {
        throw new AppError('No Muse Chrome profile is logged into muse.ai', 401, 'MUSE_NOT_LOGGED_IN');
      }
      if (reasons.includes('resting') && reasons.every(reason => reason !== 'failing')) {
        throw new AppError(
          'No Muse Chrome profile could make images: each is resting after a Muse limit or not logged into muse.ai',
          429,
          'MUSE_ALL_RESTING',
        );
      }
    }
    log(`[muse] batch done: ${generatedCount} saved, ${failedCount} failed`);
    return { results, generatedCount, failedCount };
  } finally {
    batchDone = true;
    await closeChromeProfiles([...openedProfileIds]).catch(() => undefined);
  }
}
