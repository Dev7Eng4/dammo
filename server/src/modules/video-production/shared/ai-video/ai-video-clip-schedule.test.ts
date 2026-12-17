import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { msToSrtTimestamp, srtTimestampToMs } from '../../../../infrastructure/subtitle/srt-utils.js';
import { tryParseAiVideoSceneResponse } from './ai-video-scene-response.js';
import {
  clipMarkInstructions,
  clipScheduleBands,
  planScheduledClips,
  splitCuesByClipSchedule,
  withPlannedClipSpans,
  type PlannedClip,
} from './ai-video-clip-schedule.js';
import type { AiVideoScenePrompt } from './ai-video.types.js';

type Spec = number | { sec: number; prompt?: string; title?: boolean; noImage?: boolean };

/** Back-to-back scenes from their lengths in seconds. */
function build(specs: Spec[]): AiVideoScenePrompt[] {
  let startMs = 0;
  return specs.map(spec => {
    const { sec, prompt = 'a quiet room', title = false, noImage = false } = typeof spec === 'number' ? { sec: spec } : spec;
    const scene: AiVideoScenePrompt = {
      prompt,
      startTime: msToSrtTimestamp(startMs),
      endTime: msToSrtTimestamp(startMs + sec * 1_000),
      ...(title ? { type: 'title' as const, title: 'Chapter' } : noImage ? {} : { path: 'images/x.jpg' }),
    };
    startMs += sec * 1_000;
    return scene;
  });
}

const startOf = (scenes: AiVideoScenePrompt[], clip: PlannedClip) => srtTimestampToMs(scenes[clip.index]!.startTime) / 1_000;
const windowOf = (scenes: AiVideoScenePrompt[], clip: PlannedClip) => {
  const after = scenes[clip.index + clip.span];
  const endMs = after ? srtTimestampToMs(after.startTime) : srtTimestampToMs(scenes.at(-1)!.endTime);
  return (endMs - srtTimestampToMs(scenes[clip.index]!.startTime)) / 1_000;
};

describe('clip schedule bands', () => {
  test('a 10-minute video has four bands with their max scene length', () => {
    assert.deepEqual(
      clipScheduleBands(600).map(band => [band.fromSec, band.toSec, band.maxSceneSec]),
      [
        [0, 60, 10],
        [60, 180, 8],
        [180, 300, 12],
        [300, Infinity, 15],
      ],
    );
  });

  test('a short video has no "3 min to midpoint" band', () => {
    assert.deepEqual(clipScheduleBands(240).map(band => band.maxSceneSec), [10, 8, 15]);
  });

  test('cues go to the band they start in', () => {
    const cues = [0, 59, 60, 200, 400].map(sec => ({
      text: 'x',
      startTime: msToSrtTimestamp(sec * 1_000),
      endTime: msToSrtTimestamp(sec * 1_000 + 900),
    }));
    assert.deepEqual(
      splitCuesByClipSchedule(cues, 600).map(entry => [entry.band.maxSceneSec, entry.cues.length]),
      [
        [10, 2],
        [8, 1],
        [12, 1],
        [15, 1],
      ],
    );
  });
});

describe('planScheduledClips', () => {
  // 15 scenes of 4 s (first minute), then 5 s scenes up to 10 minutes.
  const scenes = build([...Array.from({ length: 15 }, () => 4), ...Array.from({ length: 108 }, () => 5)]);
  const plan = planScheduledClips(scenes);

  test('the first minute is clips back to back, each 8–10 s', () => {
    const intro = plan.filter(clip => startOf(scenes, clip) < 60);
    assert.deepEqual(intro.map(clip => clip.index), [0, 2, 4, 6, 8, 10, 12, 14]);
    for (const clip of intro) assert.ok(windowOf(scenes, clip) >= 8 && windowOf(scenes, clip) <= 10.5);
  });

  test('1–3 min: one clip every 20–30 s, each 8–10 s', () => {
    const band = plan.filter(clip => startOf(scenes, clip) >= 60 && startOf(scenes, clip) < 180);
    assert.deepEqual(band.map(clip => startOf(scenes, clip)), [80, 100, 120, 140, 160]);
    for (const clip of band) assert.equal(windowOf(scenes, clip), 10);
  });

  test('3 min – midpoint: one clip every 45–90 s; no clip in the second half without chapters', () => {
    const later = plan.filter(clip => startOf(scenes, clip) >= 180);
    assert.deepEqual(later.map(clip => startOf(scenes, clip)), [205, 250, 295]);
  });

  test('clips never overlap', () => {
    for (let i = 1; i < plan.length; i += 1) assert.ok(plan[i]!.index >= plan[i - 1]!.index + plan[i - 1]!.span);
  });

  test('emotional moments win, text and charts lose', () => {
    const list = build([
      60,
      { sec: 10, prompt: 'a man reading, chart on the wall' }, // 60
      10, // 70
      { sec: 5, prompt: 'calendar with text on the desk' }, // 80
      { sec: 5, prompt: 'she smiles with tears in her eyes' }, // 85
      200,
    ]);
    const picks = planScheduledClips(list).map(clip => startOf(list, clip));
    // After the intro clip (0 s) nothing starts 20–30 s later, so the first scene after it (60 s).
    // Then 80–90 s: the tears beat the calendar, even though the calendar's clip would fit 8–10 s better.
    assert.deepEqual(picks.slice(0, 3), [0, 60, 85]);
  });

  test('second half: a clip only where a chapter starts; spans never cover a chapter start or a title', () => {
    const list = build([
      ...Array.from({ length: 30 }, () => 10), // 0–300
      ...Array.from({ length: 30 }, () => 10), // 300–600 (second half of a 700 s video)
      { sec: 3, title: true }, // 600
      4, // 603: chapter start
      4,
      ...Array.from({ length: 9 }, () => 10.3),
    ]);
    const plan2 = planScheduledClips(list);
    const chapterClip = plan2.find(clip => clip.index === 61);
    assert.ok(chapterClip, 'the chapter start gets a clip');
    assert.equal(chapterClip!.span, 2);
    assert.ok(plan2.every(clip => startOf(list, clip) < 350 || clip.index === 61), 'nothing else in the second half');
    assert.ok(plan2.every(clip => list[clip.index]!.type !== 'title'));
  });

  test('scenes without an image never get a clip', () => {
    const list = build([{ sec: 9, noImage: true }, 9, 9]);
    assert.deepEqual(planScheduledClips(list).map(clip => clip.index), [1, 2]);
  });
});

describe('LLM clip marks', () => {
  const marked = (spec: { sec: number; prompt?: string }) => spec;

  test('a marked scene beats an emotional unmarked one in the same window', () => {
    const list = build([60, 10, 10, { sec: 5, prompt: 'she smiles with tears' }, marked({ sec: 5 }), 200]);
    list[4]!.clip = true; // 85 s
    assert.deepEqual(planScheduledClips(list).map(clip => startOf(list, clip)).slice(0, 3), [0, 60, 85]);
  });

  test('second half: marked scenes get clips (at least 45 s apart) even without title cards', () => {
    const list = build(Array.from({ length: 70 }, () => 10)); // 0–700 s, midpoint 350 s
    for (const at of [40, 43, 50]) list[at]!.clip = true; // 400 s, 430 s (too close), 500 s
    const late = planScheduledClips(list).filter(clip => startOf(list, clip) >= 350);
    assert.deepEqual(late.map(clip => startOf(list, clip)), [400, 500]);
  });

  test('a mark a little early (under 20 s after the last clip) still wins, and so do the marks after it', () => {
    // Last intro clip at 51 s; the LLM (marking the 1–3 min band on its own) picked 67 s and 96 s.
    const list = build([51, 10, 6, 10, 9, 10, 6, 5, 6, 5, 6, 5, 6, 60]); // 0, 51, 61, 67, 77, 86, 96…
    for (const at of [3, 6]) list[at]!.clip = true; // 67 s, 96 s
    const picks = planScheduledClips(list).map(clip => startOf(list, clip));
    assert.deepEqual(picks.slice(0, 4), [0, 51, 67, 96]);
  });

  test('a clip already made keeps its place, even over a marked scene in the same window', () => {
    // The LLM marked 67 s and 96 s, but clips were made at 62 s and 86 s under an earlier plan.
    const list = build([51, 11, 5, 10, 9, 10, 6, 5, 6, 5, 6, 5, 6, 60]); // 0, 51, 62, 67, 77, 86, 96…
    for (const at of [3, 6]) list[at]!.clip = true;
    for (const at of [2, 5]) list[at]!.videoPath = `videos/scene-00${at + 1}.mp4`;
    const picks = planScheduledClips(list).map(clip => startOf(list, clip));
    assert.deepEqual(picks.slice(0, 4), [0, 51, 62, 86]);
  });

  test('a span never swallows a marked scene after the intro', () => {
    const list = build([60, 4, 4, 4, 300]);
    list[2]!.clip = true; // 64 s
    const plan = planScheduledClips(list);
    assert.ok(plan.every(clip => !(clip.index < 2 && clip.index + clip.span > 2)));
  });

  test('the scene template gets a clip rule for each band', () => {
    assert.match(clipMarkInstructions('intro'), /MỌI cảnh/);
    assert.match(clipMarkInstructions('chapters'), /CHỈ chọn cảnh mở một chương/);
    assert.match(clipMarkInstructions('dense'), /"motionPrompt"/);
  });

  test('the scene parser keeps the mark and the motion', () => {
    const parsed = tryParseAiVideoSceneResponse(
      {
        content: JSON.stringify([
          { prompt: 'a', startTime: '00:00:00,000', endTime: '00:00:09,000', clip: true, motionPrompt: ' she  smiles ' },
          { prompt: 'b', startTime: '00:00:09,000', endTime: '00:00:12,000' },
          { prompt: 'c', startTime: '00:00:12,000', endTime: '00:00:20,000', motion: 'steam rises from the cup' },
        ]),
        codeBlocks: [],
      } as never,
    );
    assert.deepEqual(
      parsed?.map(scene => [scene.clip, scene.motionPrompt]),
      [
        [true, 'she smiles'],
        [undefined, undefined],
        [true, 'steam rises from the cup'],
      ],
    );
  });
});

describe('withPlannedClipSpans', () => {
  test('writes planned spans but keeps a span set by hand', () => {
    const scenes = build([4, 4, 4, 4]);
    scenes[2]!.clipSpan = 2;
    const out = withPlannedClipSpans(scenes, [
      { index: 0, span: 2 },
      { index: 2, span: 1 },
    ]);
    assert.equal(out[0]!.clipSpan, 2);
    assert.equal(out[2]!.clipSpan, 2);
    assert.equal(out[1]!.clipSpan, undefined);
    assert.equal(scenes[0]!.clipSpan, undefined, 'input is not changed');
  });
});
