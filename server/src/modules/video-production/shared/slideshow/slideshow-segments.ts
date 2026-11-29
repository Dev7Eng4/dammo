import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getMediaDurationSeconds } from '../../../../infrastructure/ffmpeg/ffmpeg-probe.js';
import {
  buildH264VideoEncoderArgs,
  resolveFfmpegHwEncoder,
  resolveOutputPixelFormat,
} from '../../../../infrastructure/ffmpeg/ffmpeg-encoder.js';
import { runFfmpeg } from '../../../../infrastructure/ffmpeg/ffmpeg-runner.js';
import { mapPool } from '../../../../shared/async/map-pool.js';
import { emitDetailLog } from '../video-log.js';
import type { PreparedSlideClip, PreparedSlideshow } from './slideshow-assembler.js';
import { buildSlideshowChain, type SlideshowChain, type SlideshowChainClip } from './slideshow-chain.js';
import {
  SS_SEGMENT_CLIPS,
  SS_SEGMENT_CONCURRENCY,
  SS_SEGMENT_CRF,
  SS_SEGMENT_FILE_PREFIX,
  SS_SEGMENT_PRESET,
} from './slideshow.constants.js';
import type { ChainTransition } from './slideshow-transitions.js';

/*
 * Two-stage compose for long slideshows.
 *
 * Stage 1 renders runs of slide clips to segment files; stage 2 (the caller's final pass) joins
 * the segments with the transitions that sat on the segment boundaries. The xfade chain is a
 * left fold — ((c0 ⨯ c1) ⨯ c2) … — and a crossfade only reads the tail of its left input and the
 * head of its right input, so folding a segment and crossfading it into the next segment gives
 * the same frames and the same length as the one-pass chain, provided the first clip of a
 * segment outlasts the transitions into and out of it (boundaries are placed so it does).
 */

/** Clip index range `[start, end]` (inclusive) rendered as one segment. */
export interface SlideshowSegmentRange {
  start: number;
  end: number;
}

/** Transition as the chain builders apply it: never longer than either neighbouring clip. */
function clampTransition(transitions: ChainTransition[], clips: SlideshowChainClip[], index: number): ChainTransition {
  const transition = transitions[index]!;
  return {
    ...transition,
    durationSec: Math.min(
      transition.durationSec,
      clips[index]!.visibleDurationSec,
      clips[index + 1]!.visibleDurationSec,
    ),
  };
}

/**
 * A segment may start at clip `start` when crossfading into it there is exact: there is no
 * transition into it, or it stays on screen through both the transition into it and the one out
 * of it (otherwise those two blends would be applied in the other order).
 */
export function isSafeSegmentStart(
  clips: SlideshowChainClip[],
  transitions: ChainTransition[],
  transitionsEnabled: boolean,
  start: number,
): boolean {
  if (start <= 0 || start >= clips.length) return false;
  if (!transitionsEnabled) return true;
  const into = clampTransition(transitions, clips, start - 1).durationSec;
  if (into <= 0) return true;
  const outOf = start < clips.length - 1 ? clampTransition(transitions, clips, start).durationSec : 0;
  return clips[start]!.visibleDurationSec >= into + Math.max(0, outOf);
}

/** How far a boundary may move from its even split to land on a safe clip. */
const BOUNDARY_SEARCH_RADIUS = 6;

/**
 * Split clips into runs of about `maxClips`, sized evenly (233 clips at 40 → 6 runs of 38–39, not
 * five of 40 and one of 33). Each boundary moves to the nearest safe start within a few clips.
 */
export function planSlideshowSegments(
  clips: SlideshowChainClip[],
  transitions: ChainTransition[],
  transitionsEnabled: boolean,
  maxClips: number = SS_SEGMENT_CLIPS,
): SlideshowSegmentRange[] {
  const count = clips.length;
  const size = Math.max(2, Math.floor(maxClips));
  if (count <= size) return [{ start: 0, end: count - 1 }];

  const segmentCount = Math.ceil(count / size);
  const starts: number[] = [0];
  for (let k = 1; k < segmentCount; k += 1) {
    const ideal = Math.round((k * count) / segmentCount);
    const previous = starts[starts.length - 1]!;
    let chosen = ideal;
    for (let offset = 0; offset <= BOUNDARY_SEARCH_RADIUS; offset += 1) {
      const candidates = offset === 0 ? [ideal] : [ideal + offset, ideal - offset];
      const safe = candidates.find(
        start => start > previous && start < count && isSafeSegmentStart(clips, transitions, transitionsEnabled, start),
      );
      if (safe !== undefined) {
        chosen = safe;
        break;
      }
    }
    if (chosen > previous && chosen < count) starts.push(chosen);
  }

  return starts.map((start, index) => ({
    start,
    end: index + 1 < starts.length ? starts[index + 1]! - 1 : count - 1,
  }));
}

/** The filter chain and boundary transitions of the final pass, given each segment's real length. */
export function buildSegmentJoinChain(
  ranges: SlideshowSegmentRange[],
  segmentDurations: number[],
  clips: SlideshowChainClip[],
  transitions: ChainTransition[],
  transitionsEnabled: boolean,
): SlideshowChain {
  const segmentClips: SlideshowChainClip[] = segmentDurations.map(durationSec => ({
    visibleDurationSec: durationSec,
    holdBeforeSec: 0,
    holdAfterSec: 0,
  }));
  const boundaryTransitions = ranges.slice(0, -1).map(range => clampTransition(transitions, clips, range.end));
  return buildSlideshowChain(segmentClips, boundaryTransitions, transitionsEnabled);
}

interface SegmentJob {
  index: number;
  range: SlideshowSegmentRange;
  clips: PreparedSlideClip[];
  chain: SlideshowChain;
  outputPath: string;
}

function segmentJob(prepared: PreparedSlideshow, range: SlideshowSegmentRange, index: number): SegmentJob {
  const clips = prepared.clips.slice(range.start, range.end + 1);
  const transitions = prepared.transitions.slice(range.start, range.end);
  const chain = buildSlideshowChain(clips, transitions, prepared.transitionsEnabled);
  const key = crypto
    .createHash('sha1')
    .update(
      JSON.stringify({
        clips: clips.map(clip => [clip.path, clip.visibleDurationSec, clip.holdBeforeSec, clip.holdAfterSec]),
        transitions,
        transitionsEnabled: prepared.transitionsEnabled,
        w: prepared.config.width,
        h: prepared.config.height,
        fps: prepared.config.fps,
        crf: SS_SEGMENT_CRF,
        preset: SS_SEGMENT_PRESET,
        encoder: resolveFfmpegHwEncoder(),
      }),
    )
    .digest('hex')
    .slice(0, 16);
  return {
    index,
    range,
    clips,
    chain,
    outputPath: path.join(prepared.cacheDir, `${SS_SEGMENT_FILE_PREFIX}${key}.mp4`),
  };
}

async function fileExists(filePath: string): Promise<boolean> {
  return fs.access(filePath).then(() => true, () => false);
}

async function renderSegment(
  job: SegmentJob,
  prepared: PreparedSlideshow,
  total: number,
  onLog?: (msg: string) => void,
): Promise<void> {
  const log = (msg: string) => emitDetailLog(msg, onLog);
  const label = `segment ${job.index + 1}/${total} (clips ${job.range.start + 1}-${job.range.end + 1})`;
  if (await fileExists(job.outputPath)) {
    log(`[slideshow] ${label}: reuse ${path.basename(job.outputPath)}`);
    return;
  }

  const { fps } = prepared.config;
  const pixFmt = resolveOutputPixelFormat();
  const encodeOpts = { preset: SS_SEGMENT_PRESET, crf: SS_SEGMENT_CRF };
  const base = job.outputPath.slice(0, -'.mp4'.length);
  const filterPath = `${base}.filter.txt`;
  /* Written under a temporary name so a killed render never leaves a segment that looks complete. */
  const partPath = `${base}.part.mp4`;
  await fs.writeFile(
    filterPath,
    `${job.chain.filter ? `${job.chain.filter};` : ''}[${job.chain.outLabel}]format=${pixFmt},fps=${fps},setsar=1[vseg]`,
    'utf-8',
  );

  const args = [
    '-hide_banner',
    '-y',
    /* One decoder thread per clip: the clips are light, and per-thread frame pools are what
       makes many inputs expensive in RAM. */
    ...job.clips.flatMap(clip => ['-threads', '1', '-i', clip.path]),
    '-filter_complex_script',
    filterPath,
    '-map',
    '[vseg]',
    '-r',
    String(fps),
    '-an',
    ...buildH264VideoEncoderArgs(encodeOpts),
    '-pix_fmt',
    pixFmt,
    partPath,
  ];

  log(`[slideshow] ${label}: rendering ~${job.chain.totalDuration.toFixed(1)}s`);
  try {
    await runFfmpeg(args, {
      encodeOpts,
      expectedDurationSec: job.chain.totalDuration,
      onLog,
      label: `slideshow-segment-${job.index + 1}`,
    });
    await fs.rename(partPath, job.outputPath);
  } finally {
    await fs.unlink(filterPath).catch(() => undefined);
    await fs.unlink(partPath).catch(() => undefined);
  }
}

export interface SegmentSlideshowOptions {
  maxClips?: number;
  concurrency?: number;
  onLog?: (msg: string) => void;
}

/**
 * Returns `prepared` untouched when it has at most `maxClips` clips. Otherwise renders the
 * segments and returns a slideshow whose `clipPaths` are the segment files and whose filter
 * joins them, ready for the caller's final pass. Segments are kept in the cache folder until
 * {@link removeSlideshowSegments}, so a failed final pass can be retried without re-rendering.
 */
export async function segmentSlideshowIfLarge(
  prepared: PreparedSlideshow,
  options: SegmentSlideshowOptions = {},
): Promise<PreparedSlideshow> {
  const maxClips = options.maxClips ?? SS_SEGMENT_CLIPS;
  if (prepared.clips.length <= maxClips) return prepared;

  const log = (msg: string) => emitDetailLog(msg, options.onLog);
  const ranges = planSlideshowSegments(prepared.clips, prepared.transitions, prepared.transitionsEnabled, maxClips);
  const jobs = ranges.map((range, index) => segmentJob(prepared, range, index));
  const concurrency = options.concurrency ?? SS_SEGMENT_CONCURRENCY;
  log(
    `[slideshow] ${prepared.clips.length} clips → ${jobs.length} segments ` +
      `(≤${maxClips} clips each, ${concurrency} at a time), then one final pass`,
  );

  const startedAt = performance.now();
  await mapPool(jobs, concurrency, job => renderSegment(job, prepared, jobs.length, options.onLog));

  /* Join on each segment's real length: an encode can round a segment by a frame, and nominal
     offsets would let that drift add up over a long video. */
  const durations = await Promise.all(
    jobs.map(async job => (await getMediaDurationSeconds(job.outputPath)) || job.chain.totalDuration),
  );
  const join = buildSegmentJoinChain(ranges, durations, prepared.clips, prepared.transitions, prepared.transitionsEnabled);
  log(
    `[slideshow] segments ready | wall=${((performance.now() - startedAt) / 1000).toFixed(1)}s | ` +
      `~${join.totalDuration.toFixed(1)}s (one-pass estimate ~${prepared.totalDuration.toFixed(1)}s)`,
  );

  const segmentPaths = jobs.map(job => job.outputPath);
  return { ...prepared, ...join, clipPaths: segmentPaths, segmentPaths };
}

/** Delete the segment files once the final pass has used them (they can be several GB). */
export async function removeSlideshowSegments(prepared: PreparedSlideshow): Promise<void> {
  await Promise.all((prepared.segmentPaths ?? []).map(filePath => fs.unlink(filePath).catch(() => undefined)));
}
