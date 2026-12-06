import { paths } from '../../config/paths.js';
import { readJson, writeJson } from '../../infrastructure/storage/json-store.js';
import type { AppSettings, UpdateAppSettingsInput } from './app-settings.types.js';

export const DEFAULT_REMOVE_GEMINI_WATERMARK_PROMPT =
  'Xóa watermark (dấu sao) góc phải, giữ nguyên hình ảnh và text. Chỉ trả 1 ảnh duy nhất';

export const DEFAULT_APP_SETTINGS: AppSettings = {
  enableKenBurns: true,
  kenBurnsOnPrepare: false,
  enableImageTransitions: true,
  chromeBackgroundUseOffscreen: true,
  aiSceneDensityMaxSec: {
    high: 12,
    medium: 20,
    low: 30,
  },
  taskQueueConcurrency: 1,
  verboseVideoLogs: true,
  aiScenePromptConcurrency: 1,
  metaTabsPerProfile: 3,
  museImageProfiles: 5,
  museImageTabsPerProfile: 3,
  museVideoProfiles: 3,
  museVideoTabsPerProfile: 2,
  seedingEmailDays: 5,
  seedingYoutubeDays: 3,
  removeGeminiWatermark: false,
  removeGeminiWatermarkPrompt: DEFAULT_REMOVE_GEMINI_WATERMARK_PROMPT,
  enableUpdateTranscript: true,
  disabledUpdateTranscript: true,
};

function resolveWatermarkPrompt(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  return value.trim() || DEFAULT_REMOVE_GEMINI_WATERMARK_PROMPT;
}

function clampDays(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const rounded = Math.round(value);
  if (rounded < 1 || rounded > 365) return fallback;
  return rounded;
}

function clampSceneSec(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const rounded = Math.round(value);
  if (rounded < 1 || rounded > 300) return fallback;
  return rounded;
}

function clampConcurrency(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(8, Math.max(1, Math.round(value)));
}

/** Most Meta AI windows one profile (one account) may run at once. */
export const META_TABS_PER_PROFILE_MAX = 5;

function clampMetaTabs(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(META_TABS_PER_PROFILE_MAX, Math.max(1, Math.round(value)));
}

/** Most Chrome profiles a Muse batch may run at once, and most windows on each. */
export const MUSE_PROFILES_MAX = 20;
export const MUSE_TABS_PER_PROFILE_MAX = 5;

function clampRange(value: number | undefined, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(1, Math.round(value)));
}

function loadSettings(): AppSettings {
  const stored = readJson<Partial<AppSettings>>(paths.appSettings);
  const density = stored?.aiSceneDensityMaxSec;
  const enableUpdateTranscript =
    stored?.enableUpdateTranscript ??
    stored?.disabledUpdateTranscript ??
    DEFAULT_APP_SETTINGS.enableUpdateTranscript;

  return {
    enableKenBurns: stored?.enableKenBurns ?? DEFAULT_APP_SETTINGS.enableKenBurns,
    kenBurnsOnPrepare: stored?.kenBurnsOnPrepare ?? DEFAULT_APP_SETTINGS.kenBurnsOnPrepare,
    enableImageTransitions:
      stored?.enableImageTransitions ?? DEFAULT_APP_SETTINGS.enableImageTransitions,
    chromeBackgroundUseOffscreen:
      stored?.chromeBackgroundUseOffscreen ?? DEFAULT_APP_SETTINGS.chromeBackgroundUseOffscreen,
    aiSceneDensityMaxSec: {
      high: clampSceneSec(density?.high, DEFAULT_APP_SETTINGS.aiSceneDensityMaxSec.high),
      medium: clampSceneSec(density?.medium, DEFAULT_APP_SETTINGS.aiSceneDensityMaxSec.medium),
      low: clampSceneSec(density?.low, DEFAULT_APP_SETTINGS.aiSceneDensityMaxSec.low),
    },
    taskQueueConcurrency: clampConcurrency(
      stored?.taskQueueConcurrency,
      DEFAULT_APP_SETTINGS.taskQueueConcurrency,
    ),
    verboseVideoLogs: stored?.verboseVideoLogs ?? DEFAULT_APP_SETTINGS.verboseVideoLogs,
    aiScenePromptConcurrency: clampConcurrency(
      stored?.aiScenePromptConcurrency,
      DEFAULT_APP_SETTINGS.aiScenePromptConcurrency,
    ),
    metaTabsPerProfile: clampMetaTabs(stored?.metaTabsPerProfile, DEFAULT_APP_SETTINGS.metaTabsPerProfile),
    museImageProfiles: clampRange(stored?.museImageProfiles, MUSE_PROFILES_MAX, DEFAULT_APP_SETTINGS.museImageProfiles),
    museImageTabsPerProfile: clampRange(
      stored?.museImageTabsPerProfile ?? stored?.metaTabsPerProfile,
      MUSE_TABS_PER_PROFILE_MAX,
      DEFAULT_APP_SETTINGS.museImageTabsPerProfile,
    ),
    museVideoProfiles: clampRange(stored?.museVideoProfiles, MUSE_PROFILES_MAX, DEFAULT_APP_SETTINGS.museVideoProfiles),
    museVideoTabsPerProfile: clampRange(
      stored?.museVideoTabsPerProfile,
      MUSE_TABS_PER_PROFILE_MAX,
      DEFAULT_APP_SETTINGS.museVideoTabsPerProfile,
    ),
    seedingEmailDays: clampDays(stored?.seedingEmailDays, DEFAULT_APP_SETTINGS.seedingEmailDays),
    seedingYoutubeDays: clampDays(
      stored?.seedingYoutubeDays,
      DEFAULT_APP_SETTINGS.seedingYoutubeDays,
    ),
    removeGeminiWatermark:
      stored?.removeGeminiWatermark ?? DEFAULT_APP_SETTINGS.removeGeminiWatermark,
    removeGeminiWatermarkPrompt: resolveWatermarkPrompt(
      stored?.removeGeminiWatermarkPrompt,
      DEFAULT_APP_SETTINGS.removeGeminiWatermarkPrompt,
    ),
    enableUpdateTranscript,
    disabledUpdateTranscript: enableUpdateTranscript,
  };
}

export class AppSettingsService {
  get(): AppSettings {
    return loadSettings();
  }

  update(input: UpdateAppSettingsInput): AppSettings {
    const current = loadSettings();
    const enableUpdateTranscript =
      input.enableUpdateTranscript ??
      input.disabledUpdateTranscript ??
      current.enableUpdateTranscript;

    const next: AppSettings = {
      enableKenBurns: input.enableKenBurns ?? current.enableKenBurns,
      kenBurnsOnPrepare: input.kenBurnsOnPrepare ?? current.kenBurnsOnPrepare,
      enableImageTransitions: input.enableImageTransitions ?? current.enableImageTransitions,
      chromeBackgroundUseOffscreen:
        input.chromeBackgroundUseOffscreen ?? current.chromeBackgroundUseOffscreen,
      aiSceneDensityMaxSec: {
        high: clampSceneSec(
          input.aiSceneDensityMaxSec?.high,
          current.aiSceneDensityMaxSec.high,
        ),
        medium: clampSceneSec(
          input.aiSceneDensityMaxSec?.medium,
          current.aiSceneDensityMaxSec.medium,
        ),
        low: clampSceneSec(input.aiSceneDensityMaxSec?.low, current.aiSceneDensityMaxSec.low),
      },
      taskQueueConcurrency: clampConcurrency(
        input.taskQueueConcurrency,
        current.taskQueueConcurrency,
      ),
      verboseVideoLogs: input.verboseVideoLogs ?? current.verboseVideoLogs,
      aiScenePromptConcurrency: clampConcurrency(
        input.aiScenePromptConcurrency,
        current.aiScenePromptConcurrency,
      ),
      metaTabsPerProfile: clampMetaTabs(input.metaTabsPerProfile, current.metaTabsPerProfile),
      museImageProfiles: clampRange(input.museImageProfiles, MUSE_PROFILES_MAX, current.museImageProfiles),
      museImageTabsPerProfile: clampRange(
        input.museImageTabsPerProfile,
        MUSE_TABS_PER_PROFILE_MAX,
        current.museImageTabsPerProfile,
      ),
      museVideoProfiles: clampRange(input.museVideoProfiles, MUSE_PROFILES_MAX, current.museVideoProfiles),
      museVideoTabsPerProfile: clampRange(
        input.museVideoTabsPerProfile,
        MUSE_TABS_PER_PROFILE_MAX,
        current.museVideoTabsPerProfile,
      ),
      seedingEmailDays: clampDays(input.seedingEmailDays, current.seedingEmailDays),
      seedingYoutubeDays: clampDays(input.seedingYoutubeDays, current.seedingYoutubeDays),
      removeGeminiWatermark: input.removeGeminiWatermark ?? current.removeGeminiWatermark,
      removeGeminiWatermarkPrompt: resolveWatermarkPrompt(
        input.removeGeminiWatermarkPrompt ?? current.removeGeminiWatermarkPrompt,
        current.removeGeminiWatermarkPrompt,
      ),
      enableUpdateTranscript,
      disabledUpdateTranscript: enableUpdateTranscript,
    };
    writeJson(paths.appSettings, next);
    return next;
  }
}

export const appSettingsService = new AppSettingsService();
