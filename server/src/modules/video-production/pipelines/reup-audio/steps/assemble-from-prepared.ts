import { msToSrtTimestamp } from '../../../../../infrastructure/subtitle/srt-utils.js';
import { findFirstExisting } from '../../../../../shared/fs/file-exists.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  attachSceneImagePaths,
  readAiScenePromptsFile,
  scenesWithImagePaths,
} from '../../../shared/ai-video/index.js';
import { AI_SLIDES_DIRNAME } from '../../../shared/ai-video/ai-video.constants.js';
import type { AiVideoScenePrompt } from '../../../shared/ai-video/ai-video.types.js';
import type { VisualAssets } from '../strategies/index.js';
import { isAiSceneVideoType, type ReupAudioVideoType } from '../../../../youtube-channels/youtube-channels.types.js';

export const PREPARED_AUDIO_FILE = 'audio.mp3';
/** Prefer LLM-updated SRT (matches main pipeline), then cleaned SRT. */
export const PREPARED_SUBTITLE_FILES = ['transcript-updated.srt', 'transcript.srt'] as const;
const CENTER_IMAGE_FILE = 'background.jpg';
const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp']);

async function listAiSlideImages(slidesDir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(slidesDir, { withFileTypes: true });
    return entries
      .filter(entry => entry.isFile() && IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase()))
      .map(entry => path.join(slidesDir, entry.name))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  } catch {
    return [];
  }
}

async function loadAiScenesForAssemble(workDir: string): Promise<AiVideoScenePrompt[]> {
  try {
    const parsed = await readAiScenePromptsFile(workDir);
    if (parsed && parsed.scenes.length > 0) {
      const withPaths = await attachSceneImagePaths(parsed.scenes, workDir);
      return withPaths;
    }
  } catch {
    // fall through to folder-only fallback
  }

  const imagePaths = await listAiSlideImages(path.join(workDir, AI_SLIDES_DIRNAME));
  const slideSec = 5;
  return imagePaths.map((imagePath, index) => {
    const startMs = index * slideSec * 1_000;
    const endMs = (index + 1) * slideSec * 1_000;
    return {
      prompt: '',
      startTime: msToSrtTimestamp(startMs),
      endTime: msToSrtTimestamp(endMs),
      path: path.relative(workDir, imagePath).split(path.sep).join('/'),
    };
  });
}

/**
 * Recover visual assets the pipeline would have produced in earlier steps from
 * an already-prepared video folder. Returns missing file names for a single
 * actionable error message.
 */
export async function collectVisualAssetsFromDisk(
  workDir: string,
  videoType: ReupAudioVideoType,
  backgroundImage: string,
): Promise<{ assets: VisualAssets; missingFiles: string[] }> {
  const assets: VisualAssets = {};
  const missingFiles: string[] = [];

  if (isAiSceneVideoType(videoType)) {
    const scenes = await loadAiScenesForAssemble(workDir);
    if (scenesWithImagePaths(scenes).length === 0) {
      missingFiles.push(`${AI_SLIDES_DIRNAME}/*.jpg`);
    } else {
      assets.aiScenePrompts = scenes;
    }
    return { assets, missingFiles };
  }

  if (backgroundImage === 'one_image') {
    const centerImagePath = path.join(workDir, CENTER_IMAGE_FILE);
    try {
      await fs.access(centerImagePath);
      assets.heroImagePath = centerImagePath;
    } catch {
      missingFiles.push(CENTER_IMAGE_FILE);
    }
  }

  return { assets, missingFiles };
}
