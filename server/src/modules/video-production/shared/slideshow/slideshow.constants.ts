import { env } from '../../../../config/env.js';
import { resolveFfmpegHwEncoder } from '../../../../infrastructure/ffmpeg/ffmpeg-encoder.js';
import { appSettingsService } from '../../../app-settings/app-settings.service.js';

/**
 * Slideshow effect library constants.
 * Horizontal canvas, image-only output (no audio in this phase).
 */
export const SS_CANVAS_W = 1920;
export const SS_CANVAS_H = 1080;
export const SS_FPS = 30;

/** Default visible duration per slide (seconds), before transition overlap. */
export const SS_DEFAULT_SLIDE_DURATION = 5;
/** Default cross-transition duration (seconds) between two slides. */
export const SS_DEFAULT_TRANSITION_DURATION = 1;

/** @deprecated Prefer isKenBurnsEnabled() — kept as compile-time default only. */
export const SS_ENABLE_KEN_BURNS = true;

/** @deprecated Prefer isImageTransitionsEnabled() — kept as compile-time default only. */
export const SS_ENABLE_IMAGE_TRANSITIONS = true;

/** Runtime switch for Ken Burns pan/zoom on slideshow images. */
export function isKenBurnsEnabled(): boolean {
  return appSettingsService.get().enableKenBurns;
}

/** Runtime switch for transitions between slideshow images. */
export function isImageTransitionsEnabled(): boolean {
  return appSettingsService.get().enableImageTransitions;
}

/** Ken Burns animation runs at most this many seconds; the slide holds the final frame after. */
export const SS_MAX_KEN_BURNS_ANIMATION_SEC = 30;

/**
 * Internal upscale multiplier applied before zoompan, then scaled back to the
 * output resolution. Higher = smoother sub-pixel Ken Burns motion (works around
 * the zoompan rounding/jitter bug #4298) at the cost of memory. 4-8 work well.
 */
export const SS_TEMP_SCALE_FACTOR = 4;

/** Parallel FFmpeg workers when rendering Ken Burns slide clips. */
export const SS_CLIP_RENDER_CONCURRENCY = 4;

const SS_CLIP_RENDER_CONCURRENCY_MIN = 1;
const SS_CLIP_RENDER_LIMITS = {
  cpu: { default: 4, max: 8 },
  intel: { default: 3, max: 4 },
  nvidia: { default: 3, max: 4 },
  /** AMF can deadlock when too many encoder sessions run concurrently. */
  amd: { default: 2, max: 3 },
} as const;

/** Encoder settings for intermediate per-slide clips (kept high quality). */
export const SS_CLIP_CRF = 18;
export const SS_CLIP_PRESET = 'veryfast';

/**
 * Above this many slide clips the compose runs in two stages: segments of this many clips are
 * rendered to intermediate files, then the segments are joined in the final pass. One ffmpeg
 * process with hundreds of inputs keeps a decoder per input open (GBs of RAM) and overflows
 * the Windows command-line limit.
 */
export const SS_SEGMENT_CLIPS = 40;
/** Segments rendered at the same time (each holds up to SS_SEGMENT_CLIPS decoders). */
export const SS_SEGMENT_CONCURRENCY = 2;
/** Intermediate segments are encoded again in the final pass, so keep them near-lossless. */
export const SS_SEGMENT_CRF = 16;
export const SS_SEGMENT_PRESET = 'fast';
/** File-name prefix of segment files in the cache folder (removed after a successful compose). */
export const SS_SEGMENT_FILE_PREFIX = 'seg_';

/** Encoder settings for the final concatenated video. */
export const SS_FINAL_CRF = 20;
export const SS_FINAL_PRESET = 'medium';

export const SS_PIXEL_FORMAT = 'yuv420p';

/** Default basename of the produced slideshow video (without extension). */
export const SS_OUTPUT_VIDEO_BASENAME = 'slideshow';

/** Sub-directory name used for cached intermediate clips. */
export const SS_CACHE_DIRNAME = '.slideshow-cache';

export function resolveSlideshowClipConcurrency(): number {
  const encoder = resolveFfmpegHwEncoder();
  const limits = SS_CLIP_RENDER_LIMITS[encoder];
  const raw = env.slideshowClipConcurrency ?? limits.default;
  const requested = Number.isFinite(raw) ? Math.floor(raw) : limits.default;
  return Math.min(limits.max, Math.max(SS_CLIP_RENDER_CONCURRENCY_MIN, requested));
}
