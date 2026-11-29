import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { AiVideoScenePrompt } from '../video-production/shared/ai-video/ai-video.types.js';
import { cuesWithinScene, findLongScenes, fitPartsToScene, mergeSplitScenes } from './scene-split.js';

const t = (sec: number) => {
  const ms = Math.round(sec * 1000);
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
};
const scene = (start: number, end: number, extra: Partial<AiVideoScenePrompt> = {}): AiVideoScenePrompt => ({
  prompt: `p${start}`,
  startTime: t(start),
  endTime: t(end),
  ...extra,
});

describe('findLongScenes', () => {
  test('finds scenes over the limit, skipping title cards and multi-scene clips', () => {
    const scenes = [
      scene(0, 5),
      scene(5, 30),
      scene(30, 31, { type: 'title', title: 'T', prompt: '' }),
      scene(31, 60, { videoPath: 'videos/scene-004.mp4', clipSpan: 2 }),
      scene(60, 90),
      scene(90, 120, { videoPath: 'videos/scene-006.mp4' }),
    ];
    assert.deepEqual(findLongScenes(scenes, 12), [1, 5]);
  });
});

describe('cuesWithinScene', () => {
  test('assigns each cue to the scene holding its midpoint', () => {
    const cues = [
      { text: 'a', startTime: t(0), endTime: t(4) },
      { text: 'b', startTime: t(9), endTime: t(12) },
      { text: 'c', startTime: t(12), endTime: t(20) },
    ];
    assert.deepEqual(
      cuesWithinScene(cues, scene(0, 11)).map((cue) => cue.text),
      ['a', 'b'],
    );
  });
});

describe('fitPartsToScene', () => {
  test('makes contiguous parts covering exactly the scene', () => {
    const parts = fitPartsToScene([scene(11, 20), scene(1, 11, { references: ['hanako'] }), scene(20, 33)], scene(0, 30));
    assert.deepEqual(
      parts?.map((p) => [p.startTime, p.endTime]),
      [
        [t(0), t(11)],
        [t(11), t(20)],
        [t(20), t(30)],
      ],
    );
    assert.deepEqual(parts?.[0]?.references, ['hanako']);
  });

  test('null when the answer does not really split the scene', () => {
    assert.equal(fitPartsToScene([scene(0, 30)], scene(0, 30)), null);
    assert.equal(fitPartsToScene([scene(0, 15), scene(29.5, 30)], scene(0, 30)), null);
  });
});

describe('mergeSplitScenes', () => {
  test('first part keeps the old image and clip, later parts are new', () => {
    const scenes = [
      scene(0, 5, { path: 'images/scene-001.jpg' }),
      scene(5, 30, { path: 'images/scene-002.jpg', videoPath: 'videos/scene-002.mp4', prompt: 'old' }),
      scene(30, 35, { path: 'images/scene-003.jpg' }),
    ];
    const merged = mergeSplitScenes(scenes, new Map([[1, [scene(5, 15), scene(15, 30, { prompt: 'new' })]]]));
    assert.deepEqual(merged.oldToNew, [0, 1, 3]);
    assert.deepEqual(merged.newIndexes, [2]);
    assert.equal(merged.scenes[1]?.prompt, 'old');
    assert.equal(merged.scenes[1]?.endTime, t(15));
    assert.equal(merged.scenes[1]?.videoPath, 'videos/scene-002.mp4');
    assert.equal(merged.scenes[2]?.prompt, 'new');
    assert.equal(merged.scenes[2]?.path, undefined);
  });
});
