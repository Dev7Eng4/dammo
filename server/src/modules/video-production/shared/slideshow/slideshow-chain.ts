import { buildHardCutChain, buildXfadeChain, type ChainTransition } from './slideshow-transitions.js';

/** One rendered slide clip (or segment) as the compose step joins it. */
export interface SlideshowChainClip {
  /** Shown length: the clip plus its holds. */
  visibleDurationSec: number;
  holdBeforeSec: number;
  holdAfterSec: number;
}

export interface SlideshowChain {
  /** filter_complex fragment reading `0:v`, `1:v`, … and producing `outLabel`. May be empty. */
  filter: string;
  outLabel: string;
  totalDuration: number;
}

function buildClipHoldPads(clips: SlideshowChainClip[]): { filter: string; labels: string[] } {
  const labels: string[] = [];
  const parts: string[] = [];

  clips.forEach((clip, index) => {
    const before = clip.holdBeforeSec;
    const after = clip.holdAfterSec;
    if (before <= 0 && after <= 0) {
      labels.push(`${index}:v`);
      return;
    }

    const label = `hold${index}`;
    const options: string[] = [];
    if (before > 0) {
      options.push(`start_mode=clone:start_duration=${before.toFixed(4)}`);
    }
    if (after > 0) {
      options.push(`stop_mode=clone:stop_duration=${after.toFixed(4)}`);
    }
    parts.push(`[${index}:v]tpad=${options.join(':')}[${label}]`);
    labels.push(label);
  });

  return { filter: parts.join(';'), labels };
}

/**
 * Holds plus the join (crossfades, or hard cuts when transitions are off) for clips fed to
 * ffmpeg as inputs `0..clips.length-1`. Used for the whole slideshow and for one segment of it.
 */
export function buildSlideshowChain(
  clips: SlideshowChainClip[],
  transitions: ChainTransition[],
  transitionsEnabled: boolean,
): SlideshowChain {
  const pads = buildClipHoldPads(clips);
  const durations = clips.map(clip => clip.visibleDurationSec);
  const chain = transitionsEnabled
    ? buildXfadeChain({ clipCount: clips.length, durations, transitions, inputLabels: pads.labels })
    : buildHardCutChain(clips.length, durations, pads.labels);
  return {
    filter: [pads.filter, chain.filter].filter(part => part.length > 0).join(';'),
    outLabel: chain.outLabel,
    totalDuration: chain.totalDuration,
  };
}
