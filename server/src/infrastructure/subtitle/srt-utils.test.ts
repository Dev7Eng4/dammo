import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { msToSrtTimestamp, srtTimestampToMs } from './srt-utils.js';

describe('msToSrtTimestamp', () => {
  test('formats hours, minutes, seconds and millis', () => {
    assert.equal(msToSrtTimestamp(0), '00:00:00,000');
    assert.equal(msToSrtTimestamp(3_723_045), '01:02:03,045');
  });

  test('rounds and clamps negatives to zero', () => {
    assert.equal(msToSrtTimestamp(1_499.6), '00:00:01,500');
    assert.equal(msToSrtTimestamp(-20), '00:00:00,000');
  });

  test('round-trips with srtTimestampToMs', () => {
    assert.equal(srtTimestampToMs(msToSrtTimestamp(754_321)), 754_321);
  });
});
