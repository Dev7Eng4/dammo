import { z } from 'zod';

const sceneDensitySecSchema = z.number().int().min(1).max(300);

export const updateAppSettingsSchema = z.object({
  enableKenBurns: z.boolean().optional(),
  kenBurnsOnPrepare: z.boolean().optional(),
  enableImageTransitions: z.boolean().optional(),
  chromeBackgroundUseOffscreen: z.boolean().optional(),
  aiSceneDensityMaxSec: z
    .object({
      high: sceneDensitySecSchema.optional(),
      medium: sceneDensitySecSchema.optional(),
      low: sceneDensitySecSchema.optional(),
    })
    .optional(),
  taskQueueConcurrency: z.number().int().min(1).max(8).optional(),
  verboseVideoLogs: z.boolean().optional(),
  aiScenePromptConcurrency: z.number().int().min(1).max(8).optional(),
  metaTabsPerProfile: z.number().int().min(1).max(5).optional(),
  museImageProfiles: z.number().int().min(1).max(20).optional(),
  museImageTabsPerProfile: z.number().int().min(1).max(5).optional(),
  museVideoProfiles: z.number().int().min(1).max(20).optional(),
  museVideoTabsPerProfile: z.number().int().min(1).max(5).optional(),
  seedingEmailDays: z.number().int().min(1).max(365).optional(),
  seedingYoutubeDays: z.number().int().min(1).max(365).optional(),
  removeGeminiWatermark: z.boolean().optional(),
  removeGeminiWatermarkPrompt: z.string().max(1000).optional(),
  enableUpdateTranscript: z.boolean().optional(),
  disabledUpdateTranscript: z.boolean().optional(),
});
