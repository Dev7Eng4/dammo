import type { MediaBrowserProvider } from '../../../llm-browser/core/types.js';
import { promptsSettingsService } from '../../../prompts/prompts-settings.service.js';

/** Who turns scene images into clips in the "Ảnh → video" step: the "Tạo video" choice in Settings → Công cụ AI. */
export function defaultMotionClipProvider(): MediaBrowserProvider {
  return promptsSettingsService.get().defaultVideoProvider;
}
