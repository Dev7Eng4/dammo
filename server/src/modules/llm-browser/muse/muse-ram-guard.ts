import os from 'node:os';

/**
 * Low-RAM guard for Muse batches. Each Muse window making a clip holds about 0.55 GB of Chrome RAM (measured
 * 12/2026: 0.5 GB per open profile plus 0.55 GB per window), so 4 profiles × 3 windows can fill a 16 GB
 * machine. When free RAM drops below {@link LOW_RAM_MB}, the batch closes one window after its current clip
 * (nothing is lost) and opens no new window or stand-in profile until RAM is back.
 */

/** Below this much free RAM, one window closes. */
export const LOW_RAM_MB = 1_500;
/** Free RAM is checked this often. */
export const RAM_CHECK_MS = 10_000;
/** After a window is told to close, wait this long before closing another (its clip must finish first). */
export const RAM_COOLDOWN_MS = 90_000;

/** Free physical RAM in MB. */
export function freeRamMb(): number {
  return Math.round(os.freemem() / 1024 / 1024);
}

export function isRamLow(freeMb = freeRamMb()): boolean {
  return freeMb < LOW_RAM_MB;
}

export interface GuardedWindow {
  profileId: string;
  /** 0 is the profile's first window. */
  tabIndex: number;
  /** Already told to close after its current clip. */
  retiring: boolean;
}

/**
 * The window to close when RAM runs low: the last-opened window of the profile with the most working windows
 * (so profiles keep running on fewer windows before any profile stops). Never the last working window.
 */
export function pickWindowToClose<T extends GuardedWindow>(windows: T[]): T | undefined {
  const live = windows.filter(window => !window.retiring);
  if (live.length <= 1) return undefined;
  const perProfile = new Map<string, number>();
  for (const window of live) perProfile.set(window.profileId, (perProfile.get(window.profileId) ?? 0) + 1);
  let best: T | undefined;
  for (const window of live) {
    if (!best) {
      best = window;
      continue;
    }
    const count = perProfile.get(window.profileId)!;
    const bestCount = perProfile.get(best.profileId)!;
    if (count > bestCount || (count === bestCount && window.tabIndex > best.tabIndex)) best = window;
  }
  return best;
}
