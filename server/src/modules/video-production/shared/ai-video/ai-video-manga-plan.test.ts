import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { loadMangaPlacements, MANGA_CAPTION_PLAN_FILENAME } from './ai-video-manga-plan.js';

describe('loadMangaPlacements', () => {
  test('maps plan scenes onto scene times and skips bad entries', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manga-plan-'));
    fs.writeFileSync(
      path.join(dir, MANGA_CAPTION_PLAN_FILENAME),
      JSON.stringify({
        scenes: [
          { scene: 2, narration: 'bottom-left', bubble: 'top-right' },
          { scene: 9, narration: 'top-left' },
          { scene: 1, narration: 'middle' },
        ],
      }),
    );
    const scenes = [
      { startTime: '00:00:00,000', endTime: '00:00:05,000' },
      { startTime: '00:00:05,000', endTime: '00:00:09,500' },
    ];
    assert.deepEqual(loadMangaPlacements(dir, scenes), [
      { startMs: 5000, endMs: 9500, narration: 'bottom-left', bubble: 'top-right' },
      { startMs: 0, endMs: 5000 },
    ]);
  });

  test('no file means no placements', () => {
    assert.deepEqual(loadMangaPlacements(fs.mkdtempSync(path.join(os.tmpdir(), 'manga-plan-')), []), []);
  });
});
