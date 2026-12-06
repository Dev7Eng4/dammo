import type { AiSceneDensityMaxSec, AiVideoDensityLevel } from './ai-video.constants.js';
import type { MetaConcurrencyMode } from '../../../llm-browser/meta/meta.types.js';
import type { CaptionStyleKey } from '../render-core/caption-styles.js';
import type { PromptLanguage } from '../../../prompts/prompts.types.js';
import type { ImageSceneFlow } from '../../../prompts/image-scene-flow.js';
import type { MascotProfile } from './ai-video-mascot-profile.js';
export type { MetaConcurrencyMode };

/** @deprecated Use MetaConcurrencyMode — alias kept for existing ai-video callers. */
export type MetaImageConcurrencyMode = MetaConcurrencyMode;
export interface AiVideoVisualStyle {
  name: string;
  rule: string;
  niche: string;
}

export interface TranscriptCue {
  text: string;
  startTime: string;
  endTime: string;
}

export interface AiVideoScenePrompt {
  /** Empty for `title` scenes. */
  prompt: string;
  startTime: string;
  endTime: string;
  /** `title`: chapter/section heading shown as a locally rendered text card instead of an AI image. */
  type?: 'title';
  /** Heading text of a `title` scene. */
  title?: string;
  /** Character ids from image_scenes_with_references_step_2 (scene-with-reference) output. */
  references?: string[];
  /** Relative path under workDir when image exists, e.g. images/scene-001.jpg */
  path?: string;
  /** Relative path under workDir to the Flow image-to-video clip, e.g. videos/scene-001.mp4 */
  videoPath?: string;
  /** What moves in this scene's clip (English): written by the scene LLM (clip schedule) or the jp-psy-motion skill. */
  motionPrompt?: string;
  /**
   * The scene LLM (or the scene-split skill) chose this scene for a clip under the clip schedule; the
   * clip planner takes these first.
   */
  clip?: boolean;
  /**
   * Scenes this scene's clip covers, itself included (default 1). While the clip exists, the next
   * `clipSpan - 1` scenes' images are left out and the clip plays over their time too.
   */
  clipSpan?: number;
}

export interface AiVideoCharacterReference {
  id: string;
  name: string;
  description: string;
  /** Short identity line (name, age, gender, nationality, outfit) when the design prompt returns `base_identity`. */
  baseIdentity?: string;
  prompt: string;
  /** Relative path under workDir when image exists, e.g. image-references/tanaka.jpg */
  path?: string;
}

export interface AiVideoCharacterReferencesFile {
  youtubeVideoId: string;
  generatedAt: string;
  characterCount: number;
  characters: AiVideoCharacterReference[];
}

export interface AiVideoScenePromptsFile {
  youtubeVideoId: string;
  generatedAt: string;
  sceneCount: number;
  scenes: AiVideoScenePrompt[];
}

export interface GenerateAiVideoImagesResult {
  scenes: AiVideoScenePrompt[];
  filePath: string;
}

export interface GenerateAiVideoImagesInput {
  workDir: string;
  /**
   * Channel id; enables the channel mascot store (`mascots/` folder) for the reference flow, and the
   * channel mascot image (`mascot.*`), which makes every scene prompt revolve around the mascot.
   */
  channelId?: string;
  youtubeVideoId: string;
  visualStyle: AiVideoVisualStyle;
  subtitlePath: string;
  audioPath?: string;
  language: PromptLanguage;
  /** Human-readable niche from metadata (`detected_niche`); passed into scene prompt templates. */
  detectedNiche?: string;
  /** Channel niche id (niches.json key). Only used by the temporary hard-coded test prompts (senior-nutrition-test-prompts.ts). */
  nicheId?: string;
  /** When set, only the first N seconds of transcript are used for scene prompts. */
  maxTranscriptSec?: number;
  /** Per-density max scene duration override (defaults 8 / 30 / 60). */
  densityMaxSceneSec?: AiSceneDensityMaxSec;
  /**
   * Cut scenes by the clip schedule of `ai_interleaved_video` (≤10 s in the first minute, then ≤8 / ≤12 / ≤15 s)
   * instead of the density tiers.
   */
  clipSchedule?: boolean;
  /** Use the 2-step reference flow (character design + scene prompts). */
  useReferenceImage?: boolean;
  /**
   * Scene-image prompt flow resolved for the channel niche (see `promptsRepository.findImageSceneFlow`).
   * When omitted, the default `all` keys (`image_scenes` / `image_scenes_with_references_step_*`) are used.
   */
  sceneImageFlow?: ImageSceneFlow;
  /**
   * Set by `generateAiScenePromptsForPipeline` when the channel has a mascot image: scene prompts then use the
   * `mascot_scenes` template (instead of the niche / reference templates) and are checked to feature the mascot.
   */
  mascotProfile?: MascotProfile;
  /**
   * Set instead of `mascotProfile` when the channel's cluster gives the mascot a `host` / `rare` role
   * (psy-clusters.ts): the reference flow designs a human cast and the mascot joins it as one listed character.
   */
  hostMascot?: { profile: MascotProfile; role: 'host' | 'rare'; channelNiche?: string };
  onLog?: (msg: string) => void;
  onProgress?: (progress: {
    density: AiVideoDensityLevel;
    chunkIndex: number;
    totalChunks: number;
    attempt: number;
  }) => void;
}

export interface GenerateAiVideoImagesWithCharactersResult extends GenerateAiVideoImagesResult {
  characters: AiVideoCharacterReference[];
  characterFilePath: string;
  imageReferencesDir: string;
  /** True when scene image generation should be skipped (reference flow phase 1). */
  pauseBeforeSceneImages: boolean;
}

export interface AssembleReupAiSlideshowVideoInput {
  workDir: string;
  scenes: AiVideoScenePrompt[];
  audioPath: string;
  subtitlePath: string;
  language: string;
  captionStyleKey?: CaptionStyleKey;
  /** Final mp4 basename without extension (default: video). */
  outputBasename?: string;
  /** Temporary: burn top-left disclaimer for the first N seconds. */
  showDisclaim?: boolean;
  disclaimerText?: string;
  channelAvatarPath?: string;
  showSmallVideo?: boolean;
  /** Filename under assets/small-video (or `__auto__`). Ignored when `smallVideoPath` is set. */
  smallVideoFile?: string;
  /** Absolute path to a small-video clip (test / local override). */
  smallVideoPath?: string;
  /** Show only the first scene image, letterboxed on black, for the whole audio (no Ken Burns). */
  stillBackground?: boolean;
  /** Overrides the saved audio speed (remake videos: 1). Unset = speed from ai-render-config.json. */
  fixedAudioSpeed?: number;
  onLog?: (msg: string) => void;
}

export interface GenerateAiSceneSlideImagesInput {
  workDir: string;
  /** Channel id; its mascot image (when uploaded) is attached as the first reference of every scene. */
  channelId?: string;
  youtubeVideoId: string;
  scenes: AiVideoScenePrompt[];
  /**
   * 0-based scene indexes to regenerate even when the slide image already exists.
   * Existing files for these indexes are deleted before generation.
   */
  forceIndexes?: number[];
  /** Persisted audio speed from ai-render-config.json. */
  audioSpeed?: number;
  audioPath?: string;
  /** Saved Ken Burns flag from ai-render-config.json. Prebake runs only when this is true. */
  kenBurns?: boolean;
  /** Meta only. Default `batch`. */
  metaConcurrency?: MetaImageConcurrencyMode;
  onLog?: (msg: string) => void;
  onProgress?: (progress: {
    sceneIndex: number;
    totalScenes: number;
    batchIndex?: number;
    totalBatches?: number;
    sceneName: string;
    status: 'generating' | 'skipped';
  }) => void;
}

export interface GenerateAiSceneSlideImagesResult {
  slidesDir: string;
  imagePaths: string[];
  scenes: AiVideoScenePrompt[];
  generatedCount: number;
  skippedCount: number;
  failedCount: number;
}
