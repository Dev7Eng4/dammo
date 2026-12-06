import { timedStep } from '../../../../../shared/timing/step-timer.js';
import { assembleReupAiSlideshowVideo, AI_VIDEO_CLIP_SEC } from '../../../shared/ai-video/index.js';
import { renderFinalVideoMp4 } from '../../../shared/render-core/video-output-file.js';
import { runCelebrityStillStep, usesCelebrityStillBackground } from '../steps/celebrity-still.step.js';
import { runSceneAssetsStep } from '../steps/scene-assets.step.js';
import { resolveSceneVideoMode, runSceneVideoClipsStep } from '../steps/scene-video-clips.step.js';
import { toOnLog, type AssembleContext } from '../video-task.context.js';
import type { AssembleReadiness, VideoTypeStrategy, VisualAssets } from './video-type.strategy.js';

function timedScenesOf(assets: VisualAssets) {
  return (assets.aiScenePrompts ?? []).filter(scene => Boolean(scene.path?.trim()));
}

export const aiStrategy: VideoTypeStrategy = {
  type: 'ai',

  /* AI generates its thumbnail through the normal thumbnail flow. */
  async tryCombinedThumbnailBatch() {
    return null;
  },

  async prepareEnrichedVisuals() {
    return {};
  },

  async prepareSceneAssets(ctx) {
    const videoMode = resolveSceneVideoMode(ctx.destination.reupAudioVideoType);
    const result = usesCelebrityStillBackground(ctx.destination)
      ? await runCelebrityStillStep(ctx)
      : await runSceneAssetsStep(ctx, {
          label: 'AI',
          ...(videoMode === 'full' ? { maxSceneSec: AI_VIDEO_CLIP_SEC } : {}),
          ...(videoMode === 'interleaved' ? { clipSchedule: true } : {}),
        });

    const scenes =
      videoMode && !usesCelebrityStillBackground(ctx.destination)
        ? await runSceneVideoClipsStep(ctx, result.scenes, videoMode)
        : result.scenes;

    return {
      aiScenePrompts: scenes,
      aiScenePromptsPath: result.promptsPath,
      aiSlidesDir: result.slidesDir,
    };
  },

  async canAssemble(_ctx, assets): Promise<AssembleReadiness> {
    if (timedScenesOf(assets).length === 0) {
      console.warn('[reup-video] AI video assembly skipped: no scene images');
      return { ready: false, reason: 'AI video assembly skipped: no scene images' };
    }

    return { ready: true };
  },

  async assemble(ctx: AssembleContext, assets) {
    const { destination, log, outputBasename } = ctx;
    const timedScenes = timedScenesOf(assets);
    const allScenes = assets.aiScenePrompts ?? [];
    const stillBackground = usesCelebrityStillBackground(destination);

    ctx.beginRenderPhase?.();
    log.info(
      stillBackground
        ? 'Assembling AI video (celebrity image on black background + captions)...'
        : `Assembling AI slideshow (${timedScenes.length} timed slides + captions)...`,
    );

    const outputPath = await timedStep(
      'AI assemble video',
      () =>
        renderFinalVideoMp4(ctx.workDir, outputBasename, renderBasename => assembleReupAiSlideshowVideo({
          workDir: ctx.workDir,
          scenes: allScenes,
          audioPath: ctx.audioPath,
          subtitlePath: ctx.subtitlePath,
          language: destination.language,
          captionStyleKey: destination.captionStyleKey,
          outputBasename: renderBasename,
          ...(stillBackground ? { stillBackground } : {}),
          showDisclaim: ctx.showDisclaim,
          disclaimerText: ctx.disclaimerText,
          ...(destination.fixedAudioSpeed != null ? { fixedAudioSpeed: destination.fixedAudioSpeed } : {}),
          ...(ctx.channelAvatarPath ? { channelAvatarPath: ctx.channelAvatarPath } : {}),
          ...(destination.showSmallVideo || destination.smallVideoFile
            ? {
                showSmallVideo: destination.showSmallVideo,
                ...(destination.smallVideoFile ? { smallVideoFile: destination.smallVideoFile } : {}),
              }
            : {}),
          onLog: toOnLog(log),
        })),
      ctx.stepTimer,
    );

    log.ok(`AI video saved → ${outputBasename}.mp4`);
    return outputPath;
  },
};
