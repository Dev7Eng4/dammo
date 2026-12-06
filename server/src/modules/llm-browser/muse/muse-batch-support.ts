import fs from 'node:fs/promises';
import path from 'node:path';
import { chromeProfilesService } from '../../chrome-profiles/chrome-profiles.service.js';
import type { ChromeProfile, MuseMediaKind } from '../../chrome-profiles/chrome-profiles.types.js';
import { errorMessage } from '../../../shared/error-message.js';
import { isChromeProfileOpen, openChromeProfile } from '../../chrome-profiles/chrome-profile.runner.js';
import { MUSE_PROFILE_WARMUP_MS } from './muse.config.js';
import { museLimitFromError } from './muse-limits.js';

/**
 * Open a profile for Muse on a blank page. A profile that was not open yet waits for its VPN to connect before
 * anything loads muse.ai (the caller's `handler.open(page)` does that).
 */
export async function openMuseProfile(profile: ChromeProfile, log?: (msg: string) => void): Promise<void> {
  const alreadyOpen = isChromeProfileOpen(profile.id);
  await openChromeProfile(profile.id, profile.userDataDir, { background: true, startUrl: 'about:blank', gpu: true });
  if (alreadyOpen) return;
  log?.(`[muse] ${profile.name}: waiting ${MUSE_PROFILE_WARMUP_MS / 1000}s for the VPN before opening muse.ai`);
  await new Promise(resolve => setTimeout(resolve, MUSE_PROFILE_WARMUP_MS));
}

/**
 * Pieces shared by the Muse image and video batches: profile rests after a Muse limit, one file per attempt
 * (so two copies of a job never write the same file), and the end-of-step race ("hedge").
 */

/** File name (no extension) for one attempt; the batch renames the winner to the job's own name. */
export function attemptFileName(fileName: string, attemptId: number): string {
  return `${path.parse(fileName).name}__try${attemptId}`;
}

/** Move a finished attempt's file onto the job's file (replacing it). */
export async function promoteAttemptFile(attemptPath: string, finalPath: string): Promise<void> {
  if (path.resolve(attemptPath) === path.resolve(finalPath)) return;
  await fs.rename(attemptPath, finalPath);
}

export async function discardFile(filePath: string | undefined): Promise<void> {
  if (filePath) await fs.unlink(filePath).catch(() => undefined);
}

function formatClock(ms: number): string {
  return new Date(ms).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
}

/**
 * Split Muse profiles into those that may make this media now and those resting after a Muse limit.
 * Logs the resting ones.
 */
export function splitRestingMuseProfiles(
  profiles: ChromeProfile[],
  media: MuseMediaKind,
  log: (msg: string) => void,
  now = Date.now(),
): { ready: ChromeProfile[]; resting: { profile: ChromeProfile; until: number }[] } {
  const ready: ChromeProfile[] = [];
  const resting: { profile: ChromeProfile; until: number }[] = [];
  for (const profile of profiles) {
    const until = chromeProfilesService.museRestUntil(profile, media, now);
    if (until === undefined) ready.push(profile);
    else resting.push({ profile, until });
  }
  for (const { profile, until } of resting) {
    log(`[muse] ${profile.name}: resting after a Muse ${media} limit until ${formatClock(until)} - skipped`);
  }
  return { ready, resting };
}

/** Earliest end of the rests, for the "every profile is resting" error. */
export function earliestRestEnd(resting: { until: number }[]): string {
  return formatClock(Math.min(...resting.map(item => item.until)));
}

/**
 * When `err` is a Muse limit, store the rest on the profile and return true (the job is not at fault: it goes
 * back to the queue without using a try, and the profile stops for this batch).
 */
export function restProfileOnMuseLimit(
  profileId: string,
  label: string,
  media: MuseMediaKind,
  err: unknown,
  log: (msg: string) => void,
): boolean {
  const limit = museLimitFromError(err);
  if (!limit) return false;
  try {
    chromeProfilesService.setMuseRest(profileId, media, {
      until: new Date(limit.restUntil).toISOString(),
      kind: limit.kind,
      reason: limit.reason,
    });
  } catch (saveErr) {
    log(`[muse] ${label}: could not save the rest: ${errorMessage(saveErr)}`);
  }
  log(`[muse] ${label}: Muse ${media} limit (${limit.kind}) - resting until ${formatClock(limit.restUntil)}, its job goes to another profile`);
  return true;
}

interface RunningCopy {
  index: number;
  profileId: string;
  startedAt: number;
}

/**
 * End-of-step race. A step (all scene images, all clips) only ends when its slowest job does; a Muse job now and
 * then hangs for many minutes while the others take two. Once the queue is empty, an idle worker on another
 * profile starts a second copy of a job that has run far longer than usual; whichever copy finishes first is
 * used and the other is dropped. Each job gets at most one extra copy, and copies do not use the job's tries.
 */
export class MuseHedge {
  private readonly running = new Map<number, RunningCopy>();
  private readonly durations: number[] = [];
  private readonly hedged = new Set<number>();

  /**
   * @param minMs a job is never copied before running this long
   * @param factor ... nor before `factor` times the median time of the jobs already done
   */
  constructor(
    private readonly minMs: number,
    private readonly factor = 1.8,
  ) {}

  start(copyId: number, index: number, profileId: string, now = Date.now()): void {
    this.running.set(copyId, { index, profileId, startedAt: now });
  }

  end(copyId: number, ok: boolean, now = Date.now()): void {
    const copy = this.running.get(copyId);
    if (!copy) return;
    this.running.delete(copyId);
    if (ok) this.durations.push(now - copy.startedAt);
  }

  /** Copies of the job still running. */
  copiesOf(index: number): number {
    let copies = 0;
    for (const copy of this.running.values()) if (copy.index === index) copies += 1;
    return copies;
  }

  threshold(): number {
    if (this.durations.length < 2) return this.minMs;
    const sorted = [...this.durations].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)]!;
    return Math.max(this.minMs, median * this.factor);
  }

  /** A job a worker on `profileId` could still copy later (so it should wait instead of closing). */
  hasCandidateFor(profileId: string, isSettled: (index: number) => boolean): boolean {
    for (const copy of this.running.values()) {
      if (copy.profileId !== profileId && !this.hedged.has(copy.index) && !isSettled(copy.index)) return true;
    }
    return false;
  }

  /** The longest-running job worth a second copy on `profileId` now; marks it as copied. */
  pick(profileId: string, isSettled: (index: number) => boolean, now = Date.now()): { index: number; elapsedMs: number } | undefined {
    const threshold = this.threshold();
    let best: { index: number; elapsedMs: number } | undefined;
    for (const copy of this.running.values()) {
      if (copy.profileId === profileId || this.hedged.has(copy.index) || isSettled(copy.index)) continue;
      if (this.copiesOf(copy.index) !== 1) continue;
      const elapsedMs = now - copy.startedAt;
      if (elapsedMs < threshold) continue;
      if (!best || elapsedMs > best.elapsedMs) best = { index: copy.index, elapsedMs };
    }
    if (best) this.hedged.add(best.index);
    return best;
  }
}

/** Idle workers look for a job to copy this often. */
export const HEDGE_POLL_MS = 5_000;
