import { srtTimestampToMs } from '../../infrastructure/subtitle/srt-utils.js';
import { isTitleScene } from '../video-production/shared/ai-video/ai-video-title-card.js';
import type { AiVideoScenePrompt, TranscriptCue } from '../video-production/shared/ai-video/ai-video.types.js';

/** Shortest piece a split may leave; anything shorter is a rounding artifact of the LLM. */
const MIN_PART_MS = 1_000;

function spanMs(scene: Pick<AiVideoScenePrompt, 'startTime' | 'endTime'>): number {
  return srtTimestampToMs(scene.endTime) - srtTimestampToMs(scene.startTime);
}

/**
 * Indexes of scenes longer than `maxSec` that can be split: not title cards, and not part of a clip
 * that plays over several scenes (splitting would move which scenes that clip covers).
 */
export function findLongScenes(scenes: AiVideoScenePrompt[], maxSec: number): number[] {
  const inMultiSceneClip = new Set<number>();
  scenes.forEach((scene, index) => {
    const span = scene.videoPath ? (scene.clipSpan ?? 1) : 1;
    if (span > 1) for (let offset = 0; offset < span; offset += 1) inMultiSceneClip.add(index + offset);
  });
  return scenes
    .map((scene, index) => ({ scene, index }))
    .filter(
      ({ scene, index }) => !isTitleScene(scene) && !inMultiSceneClip.has(index) && spanMs(scene) > maxSec * 1000,
    )
    .map(({ index }) => index);
}

/** Transcript cues spoken during the scene (by their midpoint, so a cue is never in two scenes). */
export function cuesWithinScene(cues: TranscriptCue[], scene: AiVideoScenePrompt): TranscriptCue[] {
  const startMs = srtTimestampToMs(scene.startTime);
  const endMs = srtTimestampToMs(scene.endTime);
  return cues.filter((cue) => {
    const mid = (srtTimestampToMs(cue.startTime) + srtTimestampToMs(cue.endTime)) / 2;
    return mid >= startMs && mid < endMs;
  });
}

/**
 * Turn the LLM's scenes for one long scene into contiguous parts that exactly cover it: the first
 * starts at the scene's start, the last ends at its end, each next part starts where the previous
 * ends. Null when the answer does not split the scene into at least two usable parts.
 */
export function fitPartsToScene(
  parts: AiVideoScenePrompt[],
  scene: AiVideoScenePrompt,
): AiVideoScenePrompt[] | null {
  const startMs = srtTimestampToMs(scene.startTime);
  const endMs = srtTimestampToMs(scene.endTime);
  const usable = parts
    .filter((part) => !isTitleScene(part) && typeof part.prompt === 'string' && part.prompt.trim())
    .sort((a, b) => srtTimestampToMs(a.startTime) - srtTimestampToMs(b.startTime));

  const fitted: AiVideoScenePrompt[] = [];
  for (const part of usable) {
    const partStart = fitted.length === 0 ? startMs : srtTimestampToMs(part.startTime);
    const previous = fitted[fitted.length - 1];
    if (previous) {
      // A boundary too close to the previous one or to the scene's end merges into the previous part.
      if (partStart - srtTimestampToMs(previous.startTime) < MIN_PART_MS || endMs - partStart < MIN_PART_MS) continue;
      previous.endTime = part.startTime;
    }
    fitted.push({
      prompt: part.prompt.trim(),
      startTime: fitted.length === 0 ? scene.startTime : part.startTime,
      endTime: scene.endTime,
      ...(part.references?.length ? { references: part.references } : {}),
    });
  }
  return fitted.length >= 2 ? fitted : null;
}

export interface MergedSplit {
  scenes: AiVideoScenePrompt[];
  /** New index of every old scene (each old scene keeps its first part). */
  oldToNew: number[];
  /** Indexes of the new parts, which have no image yet. */
  newIndexes: number[];
}

/**
 * Replace each split scene with its parts. The first part is the old scene cut short: same prompt,
 * references, image and clip. The other parts carry only their new prompt (and references).
 */
export function mergeSplitScenes(
  scenes: AiVideoScenePrompt[],
  splits: ReadonlyMap<number, AiVideoScenePrompt[]>,
): MergedSplit {
  const merged: AiVideoScenePrompt[] = [];
  const oldToNew: number[] = [];
  const newIndexes: number[] = [];

  scenes.forEach((scene, index) => {
    oldToNew.push(merged.length);
    const parts = splits.get(index);
    if (!parts || parts.length < 2) {
      merged.push(scene);
      return;
    }
    merged.push({ ...scene, endTime: parts[0]!.endTime });
    for (const part of parts.slice(1)) {
      newIndexes.push(merged.length);
      merged.push({
        prompt: part.prompt,
        startTime: part.startTime,
        endTime: part.endTime,
        ...(part.references?.length ? { references: part.references } : {}),
      });
    }
  });

  return { scenes: merged, oldToNew, newIndexes };
}
