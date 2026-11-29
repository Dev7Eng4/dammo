import { z } from 'zod';
import { mediaBrowserProviderSchema } from '../llm-browser/llm-browser.schema.js';

export const promptPlaygroundRunSchema = z.object({
  outputType: z.enum(['text', 'image', 'video']).optional(),
  provider: z.enum(['gpt', 'gemini', 'claude']).optional(),
  imageProvider: mediaBrowserProviderSchema.optional(),
  videoProvider: mediaBrowserProviderSchema.optional(),
  userPrompt: z.string().min(1),
  promptId: z.string().min(1).optional(),
});

export type PromptPlaygroundRunBody = z.infer<typeof promptPlaygroundRunSchema>;
