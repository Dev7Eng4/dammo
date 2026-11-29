export type LlmTextProvider = 'gpt' | 'gemini' | 'claude';
/**
 * Browser AI that makes images and videos: `flow` Google Flow (Veo for video), `meta` Meta AI,
 * `muse` muse.ai (Meta's agent). Which ones a task may use is decided by that task, not by the type.
 */
export type MediaBrowserProvider = 'flow' | 'meta' | 'muse';
export const MEDIA_BROWSER_PROVIDERS = ['flow', 'meta', 'muse'] as const satisfies readonly MediaBrowserProvider[];
export const MEDIA_BROWSER_PROVIDER_LABEL: Record<MediaBrowserProvider, string> = {
  flow: 'Google Flow',
  meta: 'Meta AI',
  muse: 'Muse',
};
export type LlmBrowserProvider = LlmTextProvider | MediaBrowserProvider;
export type LlmSessionStatus = 'idle' | 'sending' | 'waiting';
export interface LlmSetupSelectors {
  modeButton?: string;
  modelButton?: string;
  optionByLabel?: string;
}
export interface LlmDomSelectors {
  promptInput: string;
  sendButton: string;
  /** One element per assistant reply (the latest one is read). */
  responseBlocks: string;
  /**
   * Text part(s) inside a reply block, read instead of the whole block (skips toolbars and other
   * chrome). Several matches are joined; falls back to the whole block when nothing matches.
   */
  responseContent?: string;
  /** Elements inside the reply text to leave out when reading it (labels, copy buttons, screen-reader text). */
  responseContentExclude?: string;
  /** Code blocks inside a reply block (relative to it). */
  responseCodeBlocks?: string;
  generatingIndicator?: string;
  conversationScrollContainer?: string;
  copyResponseButton?: string;
  /** File input that accepts image attachments; files are dropped onto the prompt when it is missing. */
  fileInput?: string;
  /** Preview chip of an attached file, used to wait until every attachment is shown. */
  attachmentPreview?: string;
}
export interface LlmProviderConfig {
  id: LlmTextProvider;
  url: string;
  selectors: LlmDomSelectors;
  setup?: LlmSetupSelectors;
  /**
   * Mark the replies on the page before sending and treat the unmarked one as the new reply, instead of
   * counting replies. Needed when the site unloads older messages from long chats (claude.ai).
   */
  markSeenReplies?: boolean;
  /**
   * Page text shown when the account is out of messages. Checked while no reply has appeared, so the
   * job fails at once with `LLM_USAGE_LIMIT` instead of waiting out the whole timeout.
   */
  usageLimitPattern?: RegExp;
}
export interface LlmSetupConfig {
  mode?: string;
  model?: string;
}
export interface LlmTextReceiveResponseOptions {
  timeoutMs?: number;
  stableMs?: number;
  /** Baseline block count trước khi submit prompt; mặc định lấy từ session sau send. */
  baselineBlockCount?: number;
}
export interface FlowReceiveResponseOptions extends LlmTextReceiveResponseOptions {
  projectId?: string;
  /** Grid image tile ids present before the prompt was submitted; the result is the first new tile. */
  knownImageIds?: ReadonlySet<string>;
  outputPath?: string;
  debugScreenshotPath?: string;
}
export interface MetaReceiveResponseOptions extends LlmTextReceiveResponseOptions {
  outputPath?: string;
  outputDir?: string;
  fileName?: string;
  debugScreenshotPath?: string;
  mediaKind?: 'image' | 'video' | 'auto';
  /** Image prompt aspect ratio prefix. Default: '16:9'. */
  aspectRatio?: '16:9' | '3:4';
  /** Save the downloaded image as-is instead of fitting it to 1280x720. */
  skipResize?: boolean;
}
export type LlmReceiveResponseOptions = FlowReceiveResponseOptions & MetaReceiveResponseOptions;
export interface LlmSendPromptOptions {
  submitWith?: 'enter' | 'button';
  /** Local images attached in order: references for Flow/Meta, chat attachments for GPT/Gemini. */
  referenceImagePaths?: string[];
}
export interface LlmTextChatOptions extends LlmTextReceiveResponseOptions, LlmSendPromptOptions {}
export interface LlmSendPromptResult {
  /** Text: response blocks before submit. Meta: message items before submit. */
  baselineBlockCount: number;
}
export interface LlmMediaAsset {
  kind: 'image' | 'video';
  sourceUrl?: string;
  localPath?: string;
}
export interface FlowOpenOptions {
  projectId?: string;
  /** Skip DOM config setup (Image / 16:9 / model) — used for API generation mode. */
  skipInitialSetup?: boolean;
}
export interface LlmBrowserResponse {
  provider: LlmBrowserProvider;
  content: string;
  codeBlocks: string[];
  elapsedMs: number;
  mediaAssets?: LlmMediaAsset[];
}
export interface LlmBrowserSession {
  profileId: string;
  provider: LlmBrowserProvider;
  openedAt: string;
  status: LlmSessionStatus;
  /** Snapshot số block trước khi submit prompt lần gửi gần nhất. */
  pendingBaselineBlockCount?: number;
}
