import fs from 'node:fs';
import path from 'node:path';
import { AppError } from '../../shared/http/errors.js';
import { promptsRepository } from '../prompts/prompts.repository.js';
import { createYoutubeProductionDestination } from '../video-production/adapters/youtube-production-destination.adapter.js';
import { PREPARED_SUBTITLE_FILES } from '../video-production/pipelines/reup-audio/steps/assemble-from-prepared.js';
import { parseVideoMetaContent } from '../video-production/shared/meta/metadata.types.js';
import {
  AI_SLIDES_DIRNAME,
  AI_VIDEOS_DIRNAME,
  generateScenePromptsForSpans,
  readAiScenePromptsFileSync,
  resolveAiScenePromptsFilePath,
  saveAiScenePromptsFile,
} from '../video-production/shared/ai-video/index.js';
import { sceneFileBaseName } from '../video-production/shared/ai-video/ai-video-scene-files.js';
import { loadTranscriptCuesFromSrt } from '../video-production/shared/ai-video/ai-video-transcript.js';
import type { AiVideoScenePrompt } from '../video-production/shared/ai-video/ai-video.types.js';
import { youtubeChannelsRepository } from '../youtube-channels/youtube-channels.repository.js';
import { channelVideoMotionService } from './channel-video-motion.service.js';
import { cuesWithinScene, findLongScenes, fitPartsToScene, mergeSplitScenes } from './scene-split.js';
import {
  resolveProductionVideoFolder,
  resolveWorkDirFilePath,
  runExclusiveSceneImageJob,
} from './video-production-ui.service.js';

export const MIN_SPLIT_MAX_SEC = 4;
export const MAX_SPLIT_MAX_SEC = 60;

export interface SplitLongScenesResult {
  /** Long scenes found. */
  longCount: number;
  /** Long scenes actually split. */
  splitCount: number;
  /** New scenes added (each needs an image). */
  addedCount: number;
}

function readDetectedNiche(workDir: string): string {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(workDir, 'video-meta.json'), 'utf8')) as unknown;
    return parseVideoMetaContent(raw)?.detected_niche?.trim() ?? '';
  } catch {
    return '';
  }
}

/** Where a scene's file goes once the scene sits at `index` (keeps the file's extension). */
function indexedPath(dir: string, index: number, currentPath: string): string {
  return path.posix.join(dir, `${sceneFileBaseName(index)}${path.extname(currentPath) || '.jpg'}`);
}

/**
 * Give every scene's image and clip the file name of its new index. Moves go through temporary
 * names first, so scene-006 can become scene-007 while scene-007 becomes scene-008.
 */
function renumberSceneFiles(workDir: string, scenes: AiVideoScenePrompt[], newIndexes: number[]): void {
  const moves: Array<{ from: string; tmp: string; to: string }> = [];
  scenes.forEach((scene, index) => {
    for (const [key, dir] of [
      ['path', AI_SLIDES_DIRNAME],
      ['videoPath', AI_VIDEOS_DIRNAME],
    ] as const) {
      const current = scene[key];
      if (typeof current !== 'string' || !current.trim()) continue;
      const from = resolveWorkDirFilePath(workDir, current);
      const target = indexedPath(dir, index, current);
      if (!from || !fs.existsSync(from)) {
        delete scene[key];
        continue;
      }
      const to = path.join(workDir, target);
      if (path.resolve(from) !== path.resolve(to)) moves.push({ from, tmp: `${from}.split-tmp`, to });
      scene[key] = target;
    }
  });

  for (const move of moves) fs.renameSync(move.from, move.tmp);
  // Files left at the new parts' names belong to no scene; they must not pass for the new images.
  for (const index of newIndexes) {
    for (const dir of [AI_SLIDES_DIRNAME, AI_VIDEOS_DIRNAME]) {
      const base = path.join(workDir, dir, sceneFileBaseName(index));
      for (const ext of ['.jpg', '.jpeg', '.png', '.webp', '.mp4']) fs.rmSync(base + ext, { force: true });
    }
  }
  for (const move of moves) {
    fs.mkdirSync(path.dirname(move.to), { recursive: true });
    fs.renameSync(move.tmp, move.to);
  }
}

/**
 * Split only the scenes longer than `maxSec`: the LLM re-cuts each one's narration with the channel's
 * scene template, the first part keeps the old image (and clip), and the other parts are left
 * without an image for "Tạo ảnh còn thiếu" to draw. Every other scene keeps its image and clip.
 */
export async function splitLongScenes(
  channelId: string,
  videoId: string,
  maxSec: number,
): Promise<SplitLongScenesResult> {
  if (!Number.isFinite(maxSec) || maxSec < MIN_SPLIT_MAX_SEC || maxSec > MAX_SPLIT_MAX_SEC) {
    throw new AppError(
      `Max scene length must be ${MIN_SPLIT_MAX_SEC}–${MAX_SPLIT_MAX_SEC}s`,
      400,
      'INVALID_SPLIT_MAX_SEC',
    );
  }
  const workDir = resolveProductionVideoFolder(channelId, videoId);
  if (channelVideoMotionService.isRunning(channelId, videoId)) {
    throw new AppError('Đang tạo clip cho video này — chờ xong rồi thử lại', 409, 'MOTION_BUSY');
  }

  return runExclusiveSceneImageJob(channelId, videoId, async () => {
    const file = readAiScenePromptsFileSync(workDir);
    if (!file || file.scenes.length === 0) {
      throw new AppError('Scene prompts not found', 404, 'SCENES_NOT_FOUND');
    }

    const longIndexes = findLongScenes(file.scenes, maxSec);
    if (longIndexes.length === 0) return { longCount: 0, splitCount: 0, addedCount: 0 };

    const subtitlePath = PREPARED_SUBTITLE_FILES.map((name) => path.join(workDir, name)).find((p) => fs.existsSync(p));
    if (!subtitlePath) {
      throw new AppError('Missing transcript.srt or transcript-updated.srt', 404, 'TRANSCRIPT_NOT_FOUND');
    }
    const cues = await loadTranscriptCuesFromSrt(subtitlePath);

    // A scene with a single sentence has no place to cut.
    const candidates = longIndexes
      .map((index) => ({ index, cues: cuesWithinScene(cues, file.scenes[index]!) }))
      .filter((candidate) => candidate.cues.length >= 2);
    if (candidates.length === 0) return { longCount: longIndexes.length, splitCount: 0, addedCount: 0 };

    const channel = youtubeChannelsRepository.findById(channelId);
    if (!channel) throw new AppError('Channel not found', 404, 'NOT_FOUND');
    const destination = await createYoutubeProductionDestination(channel);
    if (!destination.visualStyle) {
      throw new AppError('Channel has no visual style', 400, 'VALIDATION_ERROR');
    }
    const useReferenceImage = destination.useReferenceImage === true;
    const sceneImageFlow = promptsRepository.findImageSceneFlow(destination.niche, useReferenceImage);
    const audioPath = path.join(workDir, 'audio.mp3');

    const answers = await generateScenePromptsForSpans(
      {
        workDir,
        channelId,
        youtubeVideoId: videoId,
        visualStyle: destination.visualStyle,
        subtitlePath,
        ...(fs.existsSync(audioPath) ? { audioPath } : {}),
        language: destination.language,
        detectedNiche: readDetectedNiche(workDir),
        nicheId: destination.niche,
        useReferenceImage,
        ...(sceneImageFlow ? { sceneImageFlow } : {}),
      },
      candidates.map((candidate) => ({ cues: candidate.cues, maxDurationSec: maxSec })),
    );

    const splits = new Map<number, AiVideoScenePrompt[]>();
    candidates.forEach((candidate, i) => {
      const parts = answers[i] ? fitPartsToScene(answers[i]!, file.scenes[candidate.index]!) : null;
      if (parts) splits.set(candidate.index, parts);
    });
    if (splits.size === 0) {
      throw new AppError('LLM did not split any long scene — try again', 502, 'SCENE_SPLIT_FAILED');
    }

    // Re-read: the file may have changed while the LLM was answering (prompt edits, image uploads).
    const latest = readAiScenePromptsFileSync(workDir);
    if (!latest || latest.scenes.length !== file.scenes.length) {
      throw new AppError('Scenes changed while splitting — try again', 409, 'SCENES_CHANGED');
    }

    const backupPath = resolveAiScenePromptsFilePath(workDir).replace(/\.json$/, `.before-split-${Date.now()}.json`);
    fs.copyFileSync(resolveAiScenePromptsFilePath(workDir), backupPath);

    const merged = mergeSplitScenes(latest.scenes, splits);
    renumberSceneFiles(workDir, merged.scenes, merged.newIndexes);
    saveAiScenePromptsFile(workDir, { ...latest, scenes: merged.scenes });

    return { longCount: longIndexes.length, splitCount: splits.size, addedCount: merged.newIndexes.length };
  });
}

