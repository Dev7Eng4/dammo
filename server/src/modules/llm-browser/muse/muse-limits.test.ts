import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { classifyMuseLimit, isMuseLimitText, museLimitError, museLimitFromError, parseMuseWaitMs } from './muse-limits.js';
import { MuseHedge } from './muse-batch-support.js';

const NOW = Date.parse('2026-12-05T10:00:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;

describe('isMuseLimitText', () => {
  test('detects limit answers', () => {
    assert.equal(isMuseLimitText("You've reached your daily video limit. Try again tomorrow."), true);
    assert.equal(isMuseLimitText('Too many requests - please slow down.'), true);
    assert.equal(isMuseLimitText("You're out of tokens for this week."), true);
    assert.equal(isMuseLimitText('Bạn đã đạt giới hạn tạo video hôm nay.'), true);
  });

  test('leaves service outages and prompt failures alone', () => {
    assert.equal(isMuseLimitText('The video service is temporarily unavailable right now (503), try again later.'), false);
    assert.equal(isMuseLimitText('The image generator ran into an unexpected error.'), false);
    assert.equal(isMuseLimitText("I can't create that image because it shows a real person."), false);
  });
});

describe('parseMuseWaitMs', () => {
  test('reads hours and minutes', () => {
    assert.equal(parseMuseWaitMs('try again in 3 hours'), 3 * HOUR);
    assert.equal(parseMuseWaitMs('available again in 1 hour and 10 minutes'), 70 * MIN);
    assert.equal(parseMuseWaitMs('thử lại sau 45 phút'), 45 * MIN);
  });

  test('no time named', () => {
    assert.equal(parseMuseWaitMs('Try again tomorrow.'), undefined);
  });
});

describe('classifyMuseLimit', () => {
  test('daily cap without a time rests 3 hours', () => {
    const limit = classifyMuseLimit("You've reached your daily video limit.", NOW);
    assert.equal(limit.kind, 'daily');
    assert.equal(limit.restUntil, NOW + 3 * HOUR);
  });

  test('a named wait wins, plus slack', () => {
    const limit = classifyMuseLimit('Too many requests, try again in 5 minutes.', NOW);
    assert.equal(limit.kind, 'rate');
    assert.equal(limit.restUntil, NOW + 7 * MIN);
  });

  test('tokens', () => {
    assert.equal(classifyMuseLimit('You are out of tokens for this week.', NOW).kind, 'tokens');
  });
});

describe('museLimitError', () => {
  test('carries the rest in its details', () => {
    const limit = museLimitFromError(museLimitError('video', "You've reached your daily video limit.", NOW));
    assert.equal(limit?.kind, 'daily');
    assert.equal(limit?.restUntil, NOW + 3 * HOUR);
  });

  test('other errors carry none', () => {
    assert.equal(museLimitFromError(new Error('boom')), undefined);
  });
});

describe('MuseHedge', () => {
  const notSettled = () => false;

  test('copies only a job running past the threshold, on another profile, once', () => {
    const hedge = new MuseHedge(150_000);
    hedge.start(1, 0, 'A', NOW);
    assert.equal(hedge.pick('B', notSettled, NOW + 100_000), undefined);
    assert.equal(hedge.pick('A', notSettled, NOW + 200_000), undefined);
    assert.deepEqual(hedge.pick('B', notSettled, NOW + 200_000), { index: 0, elapsedMs: 200_000 });
    assert.equal(hedge.pick('C', notSettled, NOW + 300_000), undefined);
  });

  test('threshold follows the median of finished jobs', () => {
    const hedge = new MuseHedge(60_000, 2);
    for (const [copy, ms] of [[1, 100_000], [2, 120_000], [3, 140_000]] as const) {
      hedge.start(copy, copy, 'A', NOW);
      hedge.end(copy, true, NOW + ms);
    }
    assert.equal(hedge.threshold(), 240_000);
  });

  test('a settled job is never copied', () => {
    const hedge = new MuseHedge(1_000);
    hedge.start(1, 0, 'A', NOW);
    assert.equal(hedge.pick('B', () => true, NOW + 60_000), undefined);
    assert.equal(hedge.hasCandidateFor('B', () => true), false);
  });
});
