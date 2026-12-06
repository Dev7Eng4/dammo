import type { Page } from 'playwright';
import path from 'node:path';
import { randomDelay } from '../../../infrastructure/browser/human-interaction.js';
import { errorMessage } from '../../../shared/error-message.js';
import { fileExists } from '../../../shared/fs/file-exists.js';
import { AppError, isAppError } from '../../../shared/http/errors.js';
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
import { freeRamMb, isRamLow, pickWindowToClose, RAM_CHECK_MS, RAM_COOLDOWN_MS } from './muse-ram-guard.js';
import { resolveMuseVideoPath } from './muse-media.js';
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
  /** Tries per clip, each in a new side chat, preferably on a different profile. Default 3. */
  maxAttempts?: number;
  /** Profiles working at once; the other ticked profiles stand in. Default: the app's Muse setting. */
  profileCount?: number;
  /** Windows per profile. Default: the app's Muse setting. */
  tabsPerProfile?: number;
  onLog?: (msg: string) => void;
  /** After each clip, saved or failed. */
  onProgress?: (done: number, total: number, name: string, ok: boolean) => void;
}

interface MuseVideoWorker {
  label: string;
  profileId: string;
  page: Page;
  /** 0 is the profile's first window. */
  tabIndex: number;
  /** Free RAM ran low: stop after the current clip and close this window. */
  retiring: boolean;
}

/** Why a profile stopped taking clips. */
type DropReason = 'logged-out' | 'region' | 'resting' | 'failing';

/** Muse's video service is down: wait this long (times the try) before handing the clip out again. */
const SERVICE_DOWN_WAIT_MS = 60_000;
/** Wait before a profile takes its next clip after a failure. */
const RETRY_DELAY_MS = 5_000;
/** Profiles and windows start a little apart so their side chats are not created in the same second. */
const PROFILE_START_GAP_MS: [number, number] = [2_000, 5_000];
/**
 * A profile that fails this many clips in a row (not because the service is down) gives way to the next one;
 * each extra window on the profile allows one more.
 */
const MAX_PROFILE_FAILS_IN_ROW = 2;
/** A clip is copied to another profile only after running this long (a normal one takes about 2–4 min). */
const HEDGE_MIN_MS = 300_000;

/** Muse can never make videos on this profile (blocked in its country / region): untick Muse in LLM Video. */
function untickMuseVideo(profileId: string, log: (msg: string) => void): void {
  try {
    const profile = chromeProfilesService.getById(profileId);
    chromeProfilesService.updateLlms(profileId, {
      llmVideo: (profile.llmVideo ?? []).filter(llm => llm !== 'muse'),
    });
    log(`[muse] ${profile.name}: Muse unticked in LLM Video (video is not available for this account's region)`);
  } catch (err) {
    log(`[muse] could not untick Muse in LLM Video for ${profileId}: ${errorMessage(err)}`);
  }
}

/**
 * Animate scene images into clips with Muse, all at once: up to `profileCount` Chrome profiles with Muse ticked
 * in LLM Video each open `tabsPerProfile` windows (no more windows than clips; the other profiles wait as
 * stand-ins), and each window takes
 * the next clip from a shared queue (a new side chat per clip). A failed clip goes back to the queue and is
 * handed first to a profile that has not tried it, until it has used `maxAttempts`.
 *
 * A profile drops out and a stand-in profile opens in its place when it is not logged into muse.ai, when Muse
 * says video is not available for its account's country / region (Muse is then unticked in its LLM Video, so
 * later runs skip it), or when it fails {@link MAX_PROFILE_FAILS_IN_ROW} clips in a row (plus one per extra
 * window). All windows of a dropped profile stop. Clips already on disk
 * are skipped. When Muse's video service stays down for a clip's last try, the clips still waiting are not
 * tried: they keep their image.
 *
 * A profile that hits a Muse limit (daily cap, sending too fast, tokens) rests (see `muse-limits.ts`), drops
 * out like a logged-out one and is skipped by later runs until its rest ends. A lost Internet connection is not
 * the clip's or the profile's fault: workers wait until it is back and the clip keeps its tries. Once the queue
 * is empty, idle profiles race clips that have run far longer than usual ({@link MuseHedge}).
 */
export async function generateVideosFromImagesWithMuse(
  jobs: MuseImageToVideoJob[],
  options: MuseGenerateVideosOptions,
): Promise<MuseGenerateVideosResult> {
  const log = options.onLog ?? ((msg: string) => console.log(msg));
  const outputDir = path.resolve(options.outputDir);
  const allProfiles = chromeProfilesService.listProfilesForLlm('video', 'muse');
  if (allProfiles.length === 0) {
    throw new AppError(
      'No Chrome profile has Muse selected in LLM Video. Tick it on the Chrome profiles screen for a profile logged into muse.ai.',
      409,
      'NO_LLM_PROFILE',
    );
  }
  const { ready: profiles, resting } = splitRestingMuseProfiles(allProfiles, 'video', log);
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  const settings = appSettingsService.get();
  const profileCount = Math.max(1, options.profileCount ?? settings.museVideoProfiles);
  const tabsPerProfile = Math.max(1, options.tabsPerProfile ?? settings.museVideoTabsPerProfile);
  const maxFailsInRow = MAX_PROFILE_FAILS_IN_ROW + tabsPerProfile - 1;

  const failed: { name: string; reason: string }[] = [];
  let done = 0;
  const settled = jobs.map(() => false);
  let pending = 0;
  let resolveAllSettled!: () => void;
  const allSettled = new Promise<void>(resolve => {
    resolveAllSettled = resolve;
  });
  const finish = (job: MuseImageToVideoJob, ok: boolean, reason?: string): void => {
    const index = jobs.indexOf(job);
    if (settled[index]) return;
    settled[index] = true;
    if (!ok) failed.push({ name: job.name, reason: reason ?? 'failed' });
    done += 1;
    pending -= 1;
    if (pending === 0) resolveAllSettled();
    try {
      options.onProgress?.(done, jobs.length, job.name, ok);
    } catch (err) {
      log(`[muse] onProgress failed: ${errorMessage(err)}`);
    }
  };

  const queue: number[] = [];
  for (const [index, job] of jobs.entries()) {
    if (await fileExists(path.join(outputDir, `${job.name}.mp4`))) {
      done += 1;
      settled[index] = true;
    } else {
      queue.push(index);
    }
  }
  pending = queue.length;
  if (pending === 0) return { savedNames: jobs.map(job => job.name), failed };
  if (profiles.length === 0) {
    throw new AppError(
      `Every Muse profile is resting after a Muse video limit (the first is back at ${earliestRestEnd(resting)}). ` +
        'Wait, or end a rest on the Chrome profiles screen.',
      429,
      'MUSE_ALL_RESTING',
    );
  }
  const attempts = jobs.map(() => 0);
  /** Profiles that already failed each clip: the clip goes to someone else first. */
  const triedBy = jobs.map(() => new Set<string>());
  const dropped = new Map<string, DropReason>();
  const failStreak = new Map<string, number>();
  const openedProfileIds = new Set<string>();
  const standby: ChromeProfile[] = [...profiles];
  const runs: Promise<void>[] = [];
  let serviceDownUntil = 0;
  let serviceDown: string | undefined;
  let savedCount = 0;
  const hedge = new MuseHedge(HEDGE_MIN_MS);
  let nextCopyId = 0;
  let batchDone = false;
  const isSettled = (index: number) => settled[index]!;

  /** The first waiting clip this profile has not failed yet, else the first waiting clip. */
  const takeClip = (profileId: string): number | undefined => {
    const fresh = queue.findIndex(index => !triedBy[index]!.has(profileId));
    return queue.splice(fresh >= 0 ? fresh : 0, 1)[0];
  };

  /** One copy of one clip on this worker. Returns false when the worker must stop. */
  const runCopy = async (worker: MuseVideoWorker, index: number, isHedge: boolean): Promise<boolean> => {
    const job = jobs[index]!;
    const copyId = (nextCopyId += 1);
    if (!isHedge) attempts[index]! += 1;
    hedge.start(copyId, index, worker.profileId);
    let attemptPath: string | undefined;
    try {
      const response = await museBrowserService.generateVideoOnPage(worker.page, job.prompt, {
        referenceImagePaths: [job.imagePath],
        durationSeconds: job.lengthSec,
        outputDir,
        fileName: attemptFileName(job.name, copyId),
      });
      hedge.end(copyId, true);
      attemptPath = response.mediaAssets?.find(asset => asset.localPath)?.localPath;
      failStreak.set(worker.profileId, 0);
      if (batchDone || settled[index] || !attemptPath) {
        // The other copy won: this one is not needed.
        await discardFile(attemptPath);
        return true;
      }
      await promoteAttemptFile(attemptPath, resolveMuseVideoPath({ outputDir, fileName: job.name }));
      savedCount += 1;
      log(`[muse] ${worker.label}: clip ${job.name} saved${isHedge ? ' (the extra copy finished first)' : ''}`);
      finish(job, true);
      return true;
    } catch (err) {
      hedge.end(copyId, false);
      await discardFile(attemptPath);
      if (batchDone) return false;
      const reason = errorMessage(err);
      const code = isAppError(err) ? err.code : undefined;
      const otherCopyRunning = hedge.copiesOf(index) > 0;
      const giveBack = (): void => {
        // Not the clip's fault: back to the front without using a try (unless another copy still runs it).
        if (!isHedge) attempts[index]! -= 1;
        if (!otherCopyRunning && !settled[index]) queue.unshift(index);
      };

      if (code === 'MUSE_NOT_LOGGED_IN' || code === 'MUSE_REGION_BLOCKED') {
        giveBack();
        log(
          code === 'MUSE_NOT_LOGGED_IN'
            ? `[muse] ${worker.label} is not logged into muse.ai - it stops, ${job.name} goes to another profile`
            : `[muse] ${worker.label}: Muse video is not available in this account's country / region - ` +
                `it stops, ${job.name} goes to another profile`,
        );
        dropProfile(worker.profileId, code === 'MUSE_NOT_LOGGED_IN' ? 'logged-out' : 'region');
        return false;
      }
      if (restProfileOnMuseLimit(worker.profileId, worker.label, 'video', err, log)) {
        giveBack();
        dropProfile(worker.profileId, 'resting');
        return false;
      }
      if (await waitIfOffline(err, log)) {
        giveBack();
        return true;
      }
      if (settled[index]) return true;
      if (otherCopyRunning) {
        // The other copy may still make it: this failure does not count against the clip or the profile.
        if (!isHedge) attempts[index]! -= 1;
        log(`[muse] ${worker.label}: a copy of ${job.name} failed, the other copy is still running (${reason})`);
        return true;
      }

      const isServiceDown = code === 'MUSE_SERVICE_UNAVAILABLE';
      triedBy[index]!.add(worker.profileId);
      const streak = isServiceDown ? 0 : (failStreak.get(worker.profileId) ?? 0) + 1;
      failStreak.set(worker.profileId, streak);

      if (attempts[index]! < maxAttempts) {
        log(
          `[muse] ${job.name} try ${attempts[index]}/${maxAttempts} on ${worker.label} failed → back to the queue (${reason})`,
        );
        if (isServiceDown) {
          serviceDownUntil = Math.max(serviceDownUntil, Date.now() + SERVICE_DOWN_WAIT_MS * attempts[index]!);
          queue.push(index);
        } else {
          // Front of the queue, so another profile picks it up next.
          queue.unshift(index);
        }
      } else {
        log(`[muse] ${job.name} failed after ${maxAttempts} tries: ${reason}`);
        finish(job, false, reason);
        if (isServiceDown && !serviceDown) {
          serviceDown = `Muse video service unavailable: ${reason}`;
          log(`[muse] video service is down - the remaining clips keep their image`);
          return false;
        }
      }

      if (streak >= maxFailsInRow) {
        log(`[muse] ${worker.label} failed ${streak} clips in a row - it stops, another profile takes over`);
        dropProfile(worker.profileId, 'failing');
        return false;
      }
      if (!isServiceDown) await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS));
      return true;
    }
  };

  /** Windows working now (the low-RAM guard picks one of them to close). */
  const workers = new Set<MuseVideoWorker>();
  /** Windows closed for low RAM, per profile. */
  const retiredTabs = new Map<string, number>();
  let ramCooldownUntil = 0;

  /** Low free RAM: tell one window to close after its current clip, then wait for RAM to come back. */
  const checkRam = (): void => {
    if (batchDone || Date.now() < ramCooldownUntil) return;
    const freeMb = freeRamMb();
    if (!isRamLow(freeMb)) return;
    const window = pickWindowToClose([...workers]);
    if (!window) return;
    window.retiring = true;
    ramCooldownUntil = Date.now() + RAM_COOLDOWN_MS;
    log(`[muse] Low RAM (${freeMb} MB free) - ${window.label} closes after its current clip`);
  };

  const runWorker = async (worker: MuseVideoWorker): Promise<void> => {
    for (;;) {
      if (batchDone || dropped.has(worker.profileId) || serviceDown || worker.retiring) return;
      const index = takeClip(worker.profileId);
      if (index !== undefined) {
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
        log(`[muse] ${worker.label} → clip ${job.name} (try ${attempts[index]! + 1}/${maxAttempts}, ${queue.length} waiting)`);
        if (!(await runCopy(worker, index, false))) return;
        continue;
      }

      // Queue empty: race a clip that is taking far longer than usual, or wait while one still could.
      const pick = hedge.pick(worker.profileId, isSettled);
      if (pick) {
        log(
          `[muse] ${worker.label}: clip ${jobs[pick.index]!.name} has run ${Math.round(pick.elapsedMs / 1000)}s ` +
            '- starting an extra copy here, the first to finish is used',
        );
        if (!(await runCopy(worker, pick.index, true))) return;
        continue;
      }
      if (!hedge.hasCandidateFor(worker.profileId, isSettled)) return;
      await new Promise(resolve => setTimeout(resolve, HEDGE_POLL_MS));
    }
  };

  /** Open a profile's windows; each starts working as soon as its Muse side chat is ready. */
  const startProfile = async (profile: ChromeProfile, tabs: number, delayIndex: number): Promise<void> => {
    if (delayIndex > 0) {
      await randomDelay(PROFILE_START_GAP_MS[0] * delayIndex, PROFILE_START_GAP_MS[1] * delayIndex);
    }
    if (queue.length === 0 || serviceDown || batchDone) return;
    try {
      log(`[muse] Opening Chrome profile ${profile.name} (${tabs} tab)`);
      try {
        await openMuseProfile(profile, log);
      } catch (err) {
        if (batchDone) return;
        log(`[muse] Profile ${profile.name} stopped: ${errorMessage(err)}`);
        dropProfile(profile.id, 'failing', tabs);
        return;
      }
      openedProfileIds.add(profile.id);
      await Promise.all(
        Array.from({ length: tabs }, async (_, tabIndex) => {
          if (tabIndex > 0) {
            await randomDelay(PROFILE_START_GAP_MS[0] * tabIndex, PROFILE_START_GAP_MS[1] * tabIndex);
          }
          if (queue.length === 0 || serviceDown || batchDone || dropped.has(profile.id)) return;
          const label = tabs > 1 ? `${profile.name}#${tabIndex + 1}` : profile.name;
          if (tabIndex > 0 && isRamLow()) {
            log(`[muse] Low RAM (${freeRamMb()} MB free) - ${label} is not opened`);
            return;
          }
          let worker: MuseVideoWorker | undefined;
          try {
            const page = tabIndex === 0 ? await getChromeProfilePage(profile.id) : await createChromeProfileWindow(profile.id);
            // A new window sits on its blank page a moment before loading muse.ai through the VPN.
            if (tabIndex > 0) await new Promise(resolve => setTimeout(resolve, MUSE_EXTRA_TAB_WAIT_MS));
            await getMuseBrowserHandler().open(page);
            worker = { label, profileId: profile.id, page, tabIndex, retiring: false };
            workers.add(worker);
            await runWorker(worker);
            if (worker.retiring && !batchDone) {
              retiredTabs.set(profile.id, (retiredTabs.get(profile.id) ?? 0) + 1);
              // The profile's first window stays until the profile closes (below).
              if (tabIndex > 0) await page.close().catch(() => undefined);
              log(`[muse] ${label} closed (low RAM)`);
            }
          } catch (err) {
            if (batchDone) return;
            log(`[muse] ${label} stopped: ${errorMessage(err)}`);
            // Not logged in stops the whole profile; another window failing to open leaves the rest working.
            if (isAppError(err) && err.code === 'MUSE_NOT_LOGGED_IN') dropProfile(profile.id, 'logged-out', tabs);
            else if (tabIndex === 0) dropProfile(profile.id, 'failing', tabs);
          } finally {
            if (worker) workers.delete(worker);
          }
        }),
      );
    } finally {
      // A profile that dropped out, or whose windows all closed for low RAM, no longer needs Chrome.
      const allRetired = (retiredTabs.get(profile.id) ?? 0) > 0 && ![...workers].some(w => w.profileId === profile.id);
      if ((dropped.has(profile.id) || allRetired) && !batchDone) {
        await closeChromeProfiles([profile.id]).catch(() => undefined);
      }
    }
  };

  /** Open the next stand-in profile with `tabs` windows, if clips are still waiting. */
  function startNextProfile(tabs: number, delayIndex = 0, standIn = true): boolean {
    if (batchDone || queue.length === 0 || serviceDown || tabs <= 0) return false;
    if (standby.length > 0 && isRamLow()) {
      log(`[muse] Low RAM (${freeRamMb()} MB free) - no ${standIn ? 'stand-in' : 'more'} profile opened`);
      return false;
    }
    const profile = standby.shift();
    if (!profile) return false;
    if (standIn) log(`[muse] Stand-in profile ${profile.name} takes over`);
    runs.push(startProfile(profile, tabs, delayIndex));
    return true;
  }

  /** A profile stops for this batch (all its windows); a stand-in opens with as many windows. */
  function dropProfile(profileId: string, reason: DropReason, tabs = tabsPerProfile): void {
    if (dropped.has(profileId)) return;
    dropped.set(profileId, reason);
    if (reason === 'region') untickMuseVideo(profileId, log);
    startNextProfile(tabs);
  }

  const ramTimer = setInterval(checkRam, RAM_CHECK_MS);
  try {
    // Up to `profileCount` profiles, no more windows than clips; the rest are stand-ins.
    let tabsLeft = queue.length;
    for (let i = 0; i < profileCount && tabsLeft > 0; i += 1) {
      const tabs = Math.min(tabsPerProfile, tabsLeft);
      if (!startNextProfile(tabs, i, false)) break;
      tabsLeft -= tabs;
    }
    // Stand-ins started while waiting are appended to `runs`, so this waits for them too.
    const allRuns = (async () => {
      for (let i = 0; i < runs.length; i += 1) await runs[i];
    })();
    // Done when every clip is settled (a losing copy may still be running: closing its window ends it),
    // or when every worker has stopped.
    await Promise.race([allSettled, allRuns]);
    batchDone = true;

    // Clips still unsettled: the service went down, or every profile dropped out before they could run.
    const leftReason = serviceDown ?? 'No Muse profile that can make videos was left to run it';
    queue.splice(0);
    for (const [index, job] of jobs.entries()) if (!settled[index]) finish(job, false, leftReason);
    const reasons = [...openedProfileIds].map(id => dropped.get(id));
    if (savedCount === 0 && !serviceDown && reasons.length > 0 && reasons.every(Boolean)) {
      if (reasons.every(reason => reason === 'logged-out')) {
        throw new AppError('No Muse Chrome profile is logged into muse.ai', 401, 'MUSE_NOT_LOGGED_IN');
      }
      if (reasons.every(reason => reason === 'resting' || reason === 'logged-out') && reasons.includes('resting')) {
        throw new AppError(
          'No Muse profile could make videos: each is resting after a Muse limit or not logged into muse.ai',
          429,
          'MUSE_ALL_RESTING',
        );
      }
      if (reasons.every(reason => reason === 'region' || reason === 'logged-out')) {
        throw new AppError(
          "Muse video is not available for any Muse profile's account (country / region restriction)",
          403,
          'MUSE_REGION_BLOCKED',
        );
      }
    }
    log(`[muse] video batch done: ${savedCount} saved, ${failed.length} failed`);
  } finally {
    batchDone = true;
    clearInterval(ramTimer);
    await closeChromeProfiles([...openedProfileIds]).catch(() => undefined);
  }

  const savedNames: string[] = [];
  for (const job of jobs) {
    if (await fileExists(path.join(outputDir, `${job.name}.mp4`))) savedNames.push(job.name);
  }
  return { savedNames, failed };
}
