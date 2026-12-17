/**
 * Per-scene corners for manga captions, written by the jp-psy-manga skill after it looks at each
 * scene image: the narration box and the speech bubble go where they cover no face or key detail.
 *
 * File (in the video folder): { "scenes": [ { "scene": 3, "narration": "top-left", "bubble": "bottom-right" } ] }
 * `scene` is 1-based, as in the app's scene list. Scenes not listed keep the default corners.
 */
import fs from 'node:fs';
import path from 'node:path';
import { srtTimestampToMs } from '../../../../infrastructure/subtitle/srt-utils.js';
import { isMangaAnchor, type MangaAnchor, type MangaPlacement } from '../render-core/manga-caption.js';

export const MANGA_CAPTION_PLAN_FILENAME = 'manga-caption-plan.json';

export interface MangaPlanScene {
  scene: number;
  narration?: MangaAnchor;
  bubble?: MangaAnchor;
  /** Why these corners (for people reviewing the plan; the app ignores it). */
  why?: string;
}

/** Reads the plan's scene entries; a missing or unreadable file means no plan. Bad entries are skipped. */
export function readMangaPlan(workDir: string): MangaPlanScene[] {
  const file = path.join(workDir, MANGA_CAPTION_PLAN_FILENAME);
  if (!fs.existsSync(file)) return [];
  let data: unknown;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
  const scenes = (data as { scenes?: unknown })?.scenes;
  if (!Array.isArray(scenes)) return [];
  return scenes.flatMap((entry): MangaPlanScene[] => {
    const scene = Number(entry?.scene);
    if (!Number.isInteger(scene) || scene < 1) return [];
    return [
      {
        scene,
        ...(isMangaAnchor(entry.narration) ? { narration: entry.narration } : {}),
        ...(isMangaAnchor(entry.bubble) ? { bubble: entry.bubble } : {}),
      },
    ];
  });
}

/**
 * Plan entries placed on the video's timeline. `scenes` must already be on the final timeline
 * (scaled by the audio speed), like the subtitle cues they are matched against.
 */
export function loadMangaPlacements(
  workDir: string,
  scenes: Array<{ startTime: string; endTime: string }>,
): MangaPlacement[] {
  return readMangaPlan(workDir).flatMap(entry => {
    const scene = scenes[entry.scene - 1];
    if (!scene) return [];
    return [
      {
        startMs: srtTimestampToMs(scene.startTime),
        endMs: srtTimestampToMs(scene.endTime),
        ...(entry.narration ? { narration: entry.narration } : {}),
        ...(entry.bubble ? { bubble: entry.bubble } : {}),
      },
    ];
  });
}
