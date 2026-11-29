import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { writeJson } from '../../../../infrastructure/storage/json-store.js';
import { srtTimestampToMs } from '../../../../infrastructure/subtitle/srt-utils.js';
import { AI_SCENE_PROMPTS_FILENAME } from './ai-video.constants.js';
import type { AiVideoScenePrompt, AiVideoScenePromptsFile } from './ai-video.types.js';

export interface SceneOverlap {
  index: number;
  startTime: string;
  previousEndTime: string;
}

/**
 * A scene starting before the previous scene ends means the timeline went backwards,
 * which happens when a chunk's prompts are duplicated from an earlier chunk.
 */
export function findOverlappingScenes(scenes: AiVideoScenePrompt[]): SceneOverlap[] {
  const overlaps: SceneOverlap[] = [];

  for (let index = 1; index < scenes.length; index += 1) {
    const previousEndMs = srtTimestampToMs(scenes[index - 1].endTime);
    const startMs = srtTimestampToMs(scenes[index].startTime);

    if (startMs < previousEndMs) {
      overlaps.push({
        index,
        startTime: scenes[index].startTime,
        previousEndTime: scenes[index - 1].endTime,
      });
    }
  }

  return overlaps;
}

export function resolveAiScenePromptsFilePath(workDir: string): string {
  return path.join(workDir, AI_SCENE_PROMPTS_FILENAME);
}

export function buildAiScenePromptsFile(
  youtubeVideoId: string,
  scenes: AiVideoScenePrompt[],
): AiVideoScenePromptsFile {
  return {
    youtubeVideoId,
    generatedAt: new Date().toISOString(),
    sceneCount: scenes.length,
    scenes,
  };
}

export interface ReadAiScenePromptsOptions {
  /** Log tag; when set, scenes that overlap (timeline going backwards) are warned about. */
  warnOverlapsAs?: string;
}

function validateAiScenePromptsFile(
  raw: unknown,
  filePath: string,
  options?: ReadAiScenePromptsOptions,
): AiVideoScenePromptsFile | null {
  const file = raw as AiVideoScenePromptsFile | null;
  if (!file || typeof file !== 'object' || !Array.isArray(file.scenes)) return null;
  if (options?.warnOverlapsAs) {
    const overlaps = findOverlappingScenes(file.scenes);
    if (overlaps.length > 0) {
      console.warn(
        `${options.warnOverlapsAs} ${filePath}: ${overlaps.length} scene overlap — possible duplicate prompts ` +
          `(scene #${overlaps[0]!.index + 1} starts ${overlaps[0]!.startTime} < ${overlaps[0]!.previousEndTime})`,
      );
    }
  }
  return file;
}

/**
 * The video's scene file, or null when it does not exist or has no `scenes` array.
 * Throws when the file is not valid JSON.
 */
export function readAiScenePromptsFileSync(
  workDir: string,
  options?: ReadAiScenePromptsOptions,
): AiVideoScenePromptsFile | null {
  const filePath = resolveAiScenePromptsFilePath(workDir);
  if (!fsSync.existsSync(filePath)) return null;
  return validateAiScenePromptsFile(JSON.parse(fsSync.readFileSync(filePath, 'utf8')), filePath, options);
}

/** Async {@link readAiScenePromptsFileSync}. */
export async function readAiScenePromptsFile(
  workDir: string,
  options?: ReadAiScenePromptsOptions,
): Promise<AiVideoScenePromptsFile | null> {
  const filePath = resolveAiScenePromptsFilePath(workDir);
  const text = await fs.readFile(filePath, 'utf8').catch(() => null);
  if (text === null) return null;
  return validateAiScenePromptsFile(JSON.parse(text), filePath, options);
}

/**
 * Write back a scene file that was read and edited (prompts, images, clips, timing). Keeps
 * `generatedAt`, which marks when the scenes were cut: the remake screen compares it to tell
 * whether the scenes still match the script. Use {@link persistAiScenePromptsFile} for new scenes.
 */
export function saveAiScenePromptsFile(workDir: string, file: AiVideoScenePromptsFile): void {
  writeJson(resolveAiScenePromptsFilePath(workDir), { ...file, sceneCount: file.scenes.length });
}

/** Write freshly cut scenes (stamps a new `generatedAt`). */
export async function persistAiScenePromptsFile(
  workDir: string,
  youtubeVideoId: string,
  scenes: AiVideoScenePrompt[],
): Promise<string> {
  await fs.mkdir(workDir, { recursive: true });
  const filePath = resolveAiScenePromptsFilePath(workDir);
  const payload = buildAiScenePromptsFile(youtubeVideoId, scenes);
  await fs.writeFile(filePath, JSON.stringify(payload, null, 2), 'utf8');
  return filePath;
}
