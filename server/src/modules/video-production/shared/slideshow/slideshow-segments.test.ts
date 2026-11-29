import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildSlideshowChain, type SlideshowChainClip } from './slideshow-chain.js';
import {
  buildSegmentJoinChain,
  isSafeSegmentStart,
  planSlideshowSegments,
  type SlideshowSegmentRange,
} from './slideshow-segments.js';
import type { ChainTransition } from './slideshow-transitions.js';

function makeClips(durations: number[], holdAfter = 0): SlideshowChainClip[] {
  return durations.map(durationSec => ({
    visibleDurationSec: durationSec + holdAfter,
    holdBeforeSec: 0,
    holdAfterSec: holdAfter,
  }));
}

function makeTransitions(count: number, durationSec = 0.5): ChainTransition[] {
  return Array.from({ length: count }, () => ({ type: 'fade' as const, durationSec }));
}

/** Varied clip lengths between 3 and 11 seconds, deterministic. */
function variedDurations(count: number): number[] {
  return Array.from({ length: count }, (_, i) => 3 + ((i * 7) % 9) + (i % 3) * 0.25);
}

function xfadeOffsets(filter: string): number[] {
  return [...filter.matchAll(/offset=([\d.]+)/g)].map(match => Number(match[1]));
}

function assertContiguous(ranges: SlideshowSegmentRange[], count: number): void {
  assert.equal(ranges[0]!.start, 0);
  assert.equal(ranges.at(-1)!.end, count - 1);
  for (let k = 1; k < ranges.length; k += 1) {
    assert.equal(ranges[k]!.start, ranges[k - 1]!.end + 1);
  }
}

/** Segment lengths as the segment renders would produce them (each segment's own chain). */
function segmentDurations(
  ranges: SlideshowSegmentRange[],
  clips: SlideshowChainClip[],
  transitions: ChainTransition[],
  transitionsEnabled: boolean,
): number[] {
  return ranges.map(range =>
    buildSlideshowChain(
      clips.slice(range.start, range.end + 1),
      transitions.slice(range.start, range.end),
      transitionsEnabled,
    ).totalDuration,
  );
}

describe('planSlideshowSegments', () => {
  test('keeps a short slideshow in one segment', () => {
    const clips = makeClips(variedDurations(40));
    assert.deepEqual(planSlideshowSegments(clips, makeTransitions(39), true, 40), [{ start: 0, end: 39 }]);
  });

  test('splits 233 clips into 6 even segments that cover every clip once', () => {
    const clips = makeClips(variedDurations(233));
    const ranges = planSlideshowSegments(clips, makeTransitions(232), true, 40);
    assert.equal(ranges.length, 6);
    assertContiguous(ranges, 233);
    for (const range of ranges) {
      const size = range.end - range.start + 1;
      assert.ok(size >= 33 && size <= 45, `segment size ${size}`);
    }
  });

  test('a 40-minute video (600 clips) stays at ~40 clips per segment', () => {
    const clips = makeClips(variedDurations(600));
    const ranges = planSlideshowSegments(clips, makeTransitions(599), true, 40);
    assert.equal(ranges.length, 15);
    assertContiguous(ranges, 600);
  });

  test('moves a boundary off a clip too short to hold both of its transitions', () => {
    const durations = Array.from({ length: 80 }, () => 5);
    durations[40] = 0.8; // ideal start of segment 2; transitions are 0.5s in and out
    const clips = makeClips(durations);
    const transitions = makeTransitions(79);
    assert.equal(isSafeSegmentStart(clips, transitions, true, 40), false);
    const ranges = planSlideshowSegments(clips, transitions, true, 40);
    assert.equal(ranges.length, 2);
    assert.notEqual(ranges[1]!.start, 40);
    assert.ok(isSafeSegmentStart(clips, transitions, true, ranges[1]!.start));
  });

  test('any clip is a safe start with a hard cut into it or with transitions off', () => {
    const clips = makeClips([5, 0.2, 5]);
    const transitions: ChainTransition[] = [
      { type: 'fade', durationSec: 0 },
      { type: 'fade', durationSec: 0.5 },
    ];
    assert.equal(isSafeSegmentStart(clips, transitions, true, 1), true);
    assert.equal(isSafeSegmentStart(clips, makeTransitions(2), false, 1), true);
  });
});

describe('buildSegmentJoinChain', () => {
  test('joined segments have the one-pass length and crossfade at the one-pass offsets', () => {
    const clips = makeClips(variedDurations(233), 0.25);
    const transitions = makeTransitions(232, 0.6);
    const onePass = buildSlideshowChain(clips, transitions, true);
    const ranges = planSlideshowSegments(clips, transitions, true, 40);
    const join = buildSegmentJoinChain(
      ranges,
      segmentDurations(ranges, clips, transitions, true),
      clips,
      transitions,
      true,
    );

    assert.ok(Math.abs(join.totalDuration - onePass.totalDuration) < 1e-6);
    const onePassOffsets = xfadeOffsets(onePass.filter);
    const joinOffsets = xfadeOffsets(join.filter);
    assert.equal(joinOffsets.length, ranges.length - 1);
    ranges.slice(0, -1).forEach((range, k) => {
      assert.ok(
        Math.abs(joinOffsets[k]! - onePassOffsets[range.end]!) < 1e-3,
        `boundary ${k}: ${joinOffsets[k]} vs ${onePassOffsets[range.end]}`,
      );
    });
  });

  test('hard cuts join with concat and add up to the one-pass length', () => {
    const clips = makeClips(variedDurations(100));
    const transitions = makeTransitions(99);
    const onePass = buildSlideshowChain(clips, transitions, false);
    const ranges = planSlideshowSegments(clips, transitions, false, 40);
    const join = buildSegmentJoinChain(
      ranges,
      segmentDurations(ranges, clips, transitions, false),
      clips,
      transitions,
      false,
    );
    assert.match(join.filter, new RegExp(`concat=n=${ranges.length}:v=1:a=0`));
    assert.ok(Math.abs(join.totalDuration - onePass.totalDuration) < 1e-6);
  });

  test('a boundary transition keeps the clamp of the clips it sits between', () => {
    const clips = makeClips([5, 5, 0.3, 5]);
    const transitions = makeTransitions(3, 1);
    const ranges: SlideshowSegmentRange[] = [
      { start: 0, end: 1 },
      { start: 2, end: 3 },
    ];
    const join = buildSegmentJoinChain(ranges, [9, 4.3], clips, transitions, true);
    assert.match(join.filter, /duration=0\.3000/);
  });
});
