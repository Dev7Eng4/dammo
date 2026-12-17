import { sceneClipRelativePath, sceneFileBaseName } from './ai-video-scene-files.js';
import fs from 'node:fs';
import path from 'node:path';
import { srtTimestampToMs } from '../../../../infrastructure/subtitle/srt-utils.js';
import { withFlowJobLock } from '../../../llm-browser/flow/flow-job-lock.js';
import { generateVideosFromImagesWithFailover } from '../../../llm-browser/flow/flow-profile-failover.js';
import { chromeProfilesService } from '../../../chrome-profiles/chrome-profiles.service.js';
import { closeChromeProfiles } from '../../../chrome-profiles/chrome-profile.runner.js';
import type { FlowImageToVideoJob } from '../../../llm-browser/flow/flow.types.js';
import { FLOW_VIDEO_SETTINGS_ONLY } from '../../../llm-browser/flow/flow-video-ui.js';
import { emitDetailLog } from '../video-log.js';
import { AI_INTRO_VIDEO_SEC, AI_VIDEOS_DIRNAME } from './ai-video.constants.js';
import { planScheduledClips, withPlannedClipSpans, type PlannedClip } from './ai-video-clip-schedule.js';
import { generateVideosFromImagesWithMuse } from '../../../llm-browser/muse/muse-video-batch.js';
import { generateVideosFromImagesWithMeta } from '../../../llm-browser/meta/meta-video-batch.js';
import { MEDIA_BROWSER_PROVIDER_LABEL, type MediaBrowserProvider } from '../../../llm-browser/core/types.js';
import { defaultMotionClipProvider } from './motion-provider.js';
import { readClipAudioSpeed, sceneClipJobLengthSec } from './ai-video-clip-span.js';
import { persistAiScenePromptsFile } from './ai-video-scene-prompts-store.js';
import { resolveSceneImageAbsolutePath } from './ai-video-scene-timing.js';
import { isTitleScene } from './ai-video-title-card.js';
import type { AiVideoScenePrompt } from './ai-video.types.js';

export type AiSceneVideoMode = 'full' | 'intro' | 'interleaved';

/**
 * The whole scene prompt goes into the clip prompt (scene prompts run 300–900 characters). Only a runaway
 * prompt is cut, so "Copy prompt" and the automatic run always carry the full scene.
 */
const MOTION_PROMPT_CONTEXT_CHARS = 1500;

export type SceneCameraMotion = 'static' | 'gentle_push_in';

/** Wide framings have room to move in; close/medium framings (big character) would crop it. */
const WIDE_SHOT_RE = /\b(?:wide|extreme long|long|establishing|full[- ]body|aerial|panoramic)\s+shot\b|\bwide angle\b|\bsmall in the (?:frame|distance)\b/i;

/**
 * Camera for a scene clip: the clip is about the character's motion, so the camera stays still
 * unless the image is a wide shot, which may get a very slight push-in.
 */
export function resolveSceneCameraMotion(scenePrompt: string): SceneCameraMotion {
  return WIDE_SHOT_RE.test(scenePrompt) ? 'gentle_push_in' : 'static';
}

const CAMERA_INSTRUCTIONS: Record<SceneCameraMotion, string> = {
  static: 'Camera: locked-off and completely still (no zoom, no pan, no push-in); only the characters and small details move.',
  gentle_push_in:
    'Camera: an extremely subtle, barely noticeable slow drift forward (at most about 2% closer over the whole clip, the framing should look almost unchanged from start to end), no pan, no zoom-in on any character.',
};

/**
 * The scene prompt as context for the clip; past MOTION_PROMPT_CONTEXT_CHARS it is cut at the last whole
 * clause (never mid-phrase) and closed with a full stop.
 */
function shortenSceneContext(scenePrompt: string): string {
  const text = scenePrompt.replace(/\s+/g, ' ').trim();
  if (text.length <= MOTION_PROMPT_CONTEXT_CHARS) return text;
  const head = text.slice(0, MOTION_PROMPT_CONTEXT_CHARS + 1);
  const end = Math.max(head.lastIndexOf(','), head.lastIndexOf(';'), head.lastIndexOf('.'));
  const cut = end > MOTION_PROMPT_CONTEXT_CHARS / 2 ? head.slice(0, end) : head.slice(0, head.lastIndexOf(' '));
  return `${cut.replace(/[,;.\s]+$/, '')}.`;
}

/**
 * Flow (Veo) prompt for one scene clip. `motionPrompt` is the scene's own motion, written for it
 * (jp-psy-motion skill); without it every scene gets the same gentle, generic motion.
 */
export function buildSceneMotionPrompt(scenePrompt: string, motionPrompt?: string): string {
  const context = shortenSceneContext(scenePrompt);
  const motion = motionPrompt?.replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '');
  return (
    (motion
      ? `Animate this illustration: ${motion}. Motion stays gentle and natural, as in a calm animated film. `
      : 'Animate this illustration with gentle, natural character motion (expressions, gestures, small body movement). ') +
    `${CAMERA_INSTRUCTIONS[resolveSceneCameraMotion(scenePrompt)]} ` +
    'Keep every character fully inside the frame as in the start frame; never crop heads or bodies. ' +
    'Keep the exact art style, colors and composition of the start frame. ' +
    'No cuts, no text, no new characters, no sudden changes. ' +
    `Scene: ${context}`
  );
}

/**
 * Clips the given mode makes (only scenes that already have an image; never title cards). `full` and
 * `intro` make one clip per scene; `interleaved` follows the clip schedule (ai-video-clip-schedule.ts),
 * whose clips may cover the next scenes too.
 */
export function planScenesForVideo(
  scenes: AiVideoScenePrompt[],
  mode: AiSceneVideoMode,
  introSec: number = AI_INTRO_VIDEO_SEC,
  audioSpeed = 1,
): PlannedClip[] {
  if (mode === 'interleaved') return planScheduledClips(scenes, audioSpeed);
  const planned: PlannedClip[] = [];
  scenes.forEach((scene, index) => {
    if (!scene.path?.trim() || isTitleScene(scene)) return;
    if (mode === 'intro' && srtTimestampToMs(scene.startTime) >= introSec * 1_000) return;
    planned.push({ index, span: 1 });
  });
  return planned;
}

/** Scene indexes that become video clips for the given mode (see planScenesForVideo). */
export function selectScenesForVideo(
  scenes: AiVideoScenePrompt[],
  mode: AiSceneVideoMode,
  introSec: number = AI_INTRO_VIDEO_SEC,
): number[] {
  return planScenesForVideo(scenes, mode, introSec).map(clip => clip.index);
}

/**
 * The mode's clips with their spans written onto the scenes (`clipSpan`), so each clip is made as long
 * as the time it fills. Spans already set by hand or by the motion skill are kept.
 */
export function planSceneClipsOnScenes(
  workDir: string,
  scenes: AiVideoScenePrompt[],
  mode: AiSceneVideoMode,
): { indexes: number[]; scenes: AiVideoScenePrompt[] } {
  const plan = planScenesForVideo(scenes, mode, AI_INTRO_VIDEO_SEC, readClipAudioSpeed(workDir));
  return { indexes: plan.map(clip => clip.index), scenes: withPlannedClipSpans(scenes, plan) };
}

/** Of `indexes`, the scenes whose clip file is not on disk yet. */
export function scenesMissingClip(workDir: string, scenes: AiVideoScenePrompt[], indexes: number[]): number[] {
  return indexes.filter(index => {
    const clip = scenes[index]?.videoPath;
    return !clip || !fs.existsSync(path.join(workDir, clip));
  });
}

export interface MakeSceneClipFilesInput {
  workDir: string;
  scenes: AiVideoScenePrompt[];
  /** Scenes to animate (each needs an image). */
  indexes: number[];
  /** Defaults to the "Tạo video" provider in Settings → Công cụ AI. */
  provider?: MediaBrowserProvider;
  onLog?: (msg: string) => void;
  /** Muse / Meta: after each clip, saved or failed. */
  onProgress?: (done: number, total: number, name: string, ok: boolean) => void;
  /** Flow: a profile ran out of quota and the next one takes over. */
  onProfileSwitch?: (fromName: string, toName: string, remaining: number) => void;
}

export interface MakeSceneClipFilesResult {
  provider: MediaBrowserProvider;
  /** Scene indexes (of the requested ones) whose clip file now exists. */
  made: number[];
  failed: { name: string; reason: string }[];
  /** Flow settings-only check mode: nothing was made and Chrome is left open on the Flow prompt bar. */
  settingsOnly: boolean;
}

/**
 * The one place that turns scene images into clip files (`videos/scene-NNN.mp4`) with the chosen
 * provider. It only writes the clip files; callers decide how to record `videoPath` on their scenes.
 */
export async function makeSceneClipFiles(input: MakeSceneClipFilesInput): Promise<MakeSceneClipFilesResult> {
  const provider = input.provider ?? defaultMotionClipProvider();
  if (input.indexes.length === 0) return { provider, made: [], failed: [], settingsOnly: false };

  const outputDir = path.join(input.workDir, AI_VIDEOS_DIRNAME);
  const jobs: FlowImageToVideoJob[] = input.indexes.map(index => ({
    name: sceneFileBaseName(index),
    imagePath: resolveSceneImageAbsolutePath(input.workDir, input.scenes[index]!),
    prompt: buildSceneMotionPrompt(input.scenes[index]!.prompt, input.scenes[index]!.motionPrompt),
    lengthSec: sceneClipJobLengthSec(input.workDir, input.scenes, index),
  }));
  const batchOptions = { outputDir, onLog: input.onLog, onProgress: input.onProgress };

  let failed: { name: string; reason: string }[];
  if (provider === 'muse') {
    failed = (await generateVideosFromImagesWithMuse(jobs, batchOptions)).failed;
  } else if (provider === 'meta') {
    failed = (await generateVideosFromImagesWithMeta(jobs, batchOptions)).failed;
  } else {
    failed = await withFlowJobLock('flow scene clips', async () => {
      const mains = chromeProfilesService.listProfilesForLlm('video', 'flow');
      try {
        const result = await generateVideosFromImagesWithFailover(jobs, { outputDir }, {
          onProfileSwitch: (from, to, remaining) => input.onProfileSwitch?.(from.name, to.name, remaining),
        });
        return result.failed;
      } finally {
        // Settings-only check mode leaves Chrome open on the Flow prompt bar.
        if (!FLOW_VIDEO_SETTINGS_ONLY) await closeChromeProfiles(mains.map(profile => profile.id));
      }
    });
    if (FLOW_VIDEO_SETTINGS_ONLY) return { provider, made: [], failed, settingsOnly: true };
  }

  const made = input.indexes.filter(index => fs.existsSync(path.join(input.workDir, sceneClipRelativePath(index))));
  return { provider, made, failed, settingsOnly: false };
}

export interface GenerateAiSceneVideoClipsInput {
  workDir: string;
  youtubeVideoId: string;
  /** Scenes after image generation (each has `path` when its image exists). */
  scenes: AiVideoScenePrompt[];
  mode: AiSceneVideoMode;
  /** Defaults to the "Tạo video" provider in Settings → Công cụ AI. */
  provider?: MediaBrowserProvider;
  onLog?: (msg: string) => void;
}

export interface GenerateAiSceneVideoClipsResult {
  scenes: AiVideoScenePrompt[];
  requestedCount: number;
  generatedCount: number;
  failedCount: number;
}

/**
 * Pipeline step: turn the scenes the channel's video type picks into clips. Scenes whose clip could
 * not be made keep their image, so the assembler falls back to Ken Burns for them.
 */
export async function generateAiSceneVideoClips(
  input: GenerateAiSceneVideoClipsInput,
): Promise<GenerateAiSceneVideoClipsResult> {
  const log = (msg: string) => emitDetailLog(msg, input.onLog);
  const provider = input.provider ?? defaultMotionClipProvider();
  const { indexes, scenes: planned } = planSceneClipsOnScenes(input.workDir, input.scenes, input.mode);

  if (indexes.length === 0) {
    log(`[ai-video] No scene eligible for video (mode=${input.mode})`);
    return { scenes: input.scenes, requestedCount: 0, generatedCount: 0, failedCount: 0 };
  }

  log(
    `[ai-video] Generating ${indexes.length} video clip(s) via ${MEDIA_BROWSER_PROVIDER_LABEL[provider]} ` +
      `(mode=${input.mode}) → ${path.join(input.workDir, AI_VIDEOS_DIRNAME)}`,
  );
  const { made, failed } = await makeSceneClipFiles({
    workDir: input.workDir,
    scenes: planned,
    indexes,
    provider,
    onLog: log,
    onProfileSwitch: (from, to, remaining) =>
      log(`[ai-video] Flow quota exhausted on ${from}, switching to ${to} (${remaining} video(s) remaining)`),
  });
  for (const failure of failed) {
    log(`[ai-video] ${failure.name}: no video, keeping image — ${failure.reason}`);
  }

  const scenes = planned.map((scene, index) => {
    if (made.includes(index)) return { ...scene, videoPath: sceneClipRelativePath(index) };
    const { videoPath: _removed, ...rest } = scene;
    return rest;
  });

  const filePath = await persistAiScenePromptsFile(input.workDir, input.youtubeVideoId, scenes);
  log(`[ai-video] Video clips: ${made.length}/${indexes.length} ready → ${filePath}`);
  return {
    scenes,
    requestedCount: indexes.length,
    generatedCount: made.length,
    failedCount: indexes.length - made.length,
  };
}
