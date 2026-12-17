import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import {
  buildSceneMotionPrompt,
  resolveSceneCameraMotion,
  scenesMissingClip,
  selectScenesForVideo,
} from './ai-video-scene-clip-generator.js';
import { sceneClipRelativePath } from './ai-video-scene-files.js';
import type { AiVideoScenePrompt } from './ai-video.types.js';

function scene(startTime: string, withImage = true): AiVideoScenePrompt {
  return {
    prompt: 'p',
    startTime,
    endTime: '00:10:00,000',
    ...(withImage ? { path: 'images/x.jpg' } : {}),
  };
}

describe('selectScenesForVideo', () => {
  const scenes = [
    scene('00:00:00,000'),
    scene('00:00:20,000'),
    scene('00:00:40,000'),
    scene('00:01:00,000', false),
  ];

  test('full mode picks every scene that has an image', () => {
    assert.deepEqual(selectScenesForVideo(scenes, 'full'), [0, 1, 2]);
  });

  test('intro mode only picks scenes that start inside the intro window', () => {
    assert.deepEqual(selectScenesForVideo(scenes, 'intro', 30), [0, 1]);
  });

  test('interleaved mode follows the clip schedule and skips scenes without an image', () => {
    // 20 s scenes in the first minute: each is its own clip (they hold past 10 s).
    assert.deepEqual(selectScenesForVideo(scenes, 'interleaved'), [0, 1, 2]);
  });
});

describe('buildSceneMotionPrompt', () => {
  test('carries the whole scene prompt (what "Copy prompt" shows is what is sent)', () => {
    const scene = `an old man on a train platform, ${Array.from({ length: 30 }, (_, i) => `detail ${i}`).join(', ')}, no text`;
    const prompt = buildSceneMotionPrompt(`  ${scene.replace(/ /g, '   ')} `);
    assert.ok(prompt.endsWith(`Scene: ${scene}`));
  });

  test('cuts only a runaway scene prompt, at a whole clause', () => {
    const prompt = buildSceneMotionPrompt(`a quiet room, ${Array.from({ length: 300 }, (_, i) => `item ${i}`).join(', ')}`);
    assert.match(prompt, /Scene: a quiet room, item 0/);
    assert.ok(prompt.length < 2200);
    assert.match(prompt, /item \d+\.$/);
  });

  test('uses the scene motion when one was written for it', () => {
    const prompt = buildSceneMotionPrompt('an old woman at a window', '  she turns   toward the window and smiles, curtains sway. ');
    assert.match(prompt, /^Animate this illustration: she turns toward the window and smiles, curtains sway\. /);
    assert.doesNotMatch(prompt, /expressions, gestures, small body movement/);
    assert.match(prompt, /No cuts, no text/);
    assert.match(prompt, /Scene: an old woman at a window/);
  });

  test('falls back to the generic motion without one', () => {
    assert.match(buildSceneMotionPrompt('a room', '  '), /expressions, gestures, small body movement/);
  });
});

describe('scene camera motion', () => {
  test('close and medium shots keep the camera still', () => {
    assert.equal(resolveSceneCameraMotion('the mascot, close-up of its face, crying'), 'static');
    assert.equal(resolveSceneCameraMotion('the mascot sitting at a table, medium shot'), 'static');
    assert.equal(resolveSceneCameraMotion('the mascot waving'), 'static');
    assert.match(buildSceneMotionPrompt('the mascot, close-up'), /no zoom/);
  });

  test('wide shots get only a slight push-in', () => {
    assert.equal(resolveSceneCameraMotion('the mascot on a veranda, wide shot, autumn'), 'gentle_push_in');
    assert.equal(resolveSceneCameraMotion('establishing shot of a small town'), 'gentle_push_in');
    assert.match(buildSceneMotionPrompt('the mascot, wide shot'), /barely noticeable slow drift forward/);
  });
});

describe('scene clip files', () => {
  test('clip path is videos/scene-NNN.mp4, numbered from 1', () => {
    assert.equal(sceneClipRelativePath(0), 'videos/scene-001.mp4');
    assert.equal(sceneClipRelativePath(41), 'videos/scene-042.mp4');
  });

  test('scenesMissingClip keeps scenes with no clip or a clip that is not on disk', () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-'));
    try {
      fs.mkdirSync(path.join(workDir, 'videos'));
      fs.writeFileSync(path.join(workDir, 'videos', 'scene-001.mp4'), '');
      const scenes: AiVideoScenePrompt[] = [
        { ...scene('00:00:00,000'), videoPath: 'videos/scene-001.mp4' },
        { ...scene('00:00:10,000'), videoPath: 'videos/scene-002.mp4' },
        scene('00:00:20,000'),
      ];
      assert.deepEqual(scenesMissingClip(workDir, scenes, [0, 1, 2]), [1, 2]);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});
