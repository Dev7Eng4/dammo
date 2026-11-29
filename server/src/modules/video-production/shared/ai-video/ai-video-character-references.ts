import { fileExists } from '../../../../shared/fs/file-exists.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from '../../../../shared/http/errors.js';
import { chromeProfilesService } from '../../../chrome-profiles/chrome-profiles.service.js';
import { llmBrowserService } from '../../../llm-browser/text/text.service.js';
import { executePromptTemplate } from '../../../prompts/prompts.file-store.js';
import { promptsSettingsService } from '../../../prompts/prompts-settings.service.js';
import type { PromptLanguage } from '../../../prompts/prompts.types.js';
import { persistLlmParseFailure } from '../meta/persist-llm-failure.js';
import { generateImageFiles } from '../image-generation/image-file-batch.js';
import { emitDetailLog } from '../video-log.js';
import {
  AI_VIDEO_CHARACTER_DESIGN_MAX_PROMPT_CHARS,
  CHARACTER_REFERENCES_FILENAME,
  CREATE_CHARACTERS_DESIGN_PROMPT_KEY,
  IMAGE_REFERENCES_DIRNAME,
} from './ai-video.constants.js';
import { pickAiScenePromptChromeProfile } from './ai-video-chrome-profile.js';
import { tryParseAiVideoCharacterResponse } from './ai-video-scene-response.js';
import {
  clipTranscriptCuesToMaxChars,
  loadTranscriptCuesFromSrt,
} from './ai-video-transcript.js';
import type {
  AiVideoCharacterReference,
  AiVideoCharacterReferencesFile,
  AiVideoVisualStyle,
  MetaImageConcurrencyMode,
} from './ai-video.types.js';
import { contentTaskProvider } from '../../../prompts/content-task.js';
import {
  buildSeniorNutritionCharacterPrompt,
  isSeniorNutritionTestNiche,
} from './senior-nutrition-test-prompts.js';

const MAX_LLM_RETRIES = 3;
const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'] as const;

export interface GenerateCharacterReferencesInput {
  workDir: string;
  youtubeVideoId: string;
  visualStyle: AiVideoVisualStyle;
  subtitlePath: string;
  language: PromptLanguage;
  /** Human-readable niche from metadata (`detected_niche`); passed into character prompt template. */
  detectedNiche?: string;
  /** Channel niche id; only used by the temporary hard-coded test prompts (senior-nutrition-test-prompts.ts). */
  nicheId?: string;
  /** Character design template key (step 1 of the reference flow); defaults to the `all` flow key. */
  promptKey?: string;
  onLog?: (msg: string) => void;
}

export interface GenerateCharacterReferencesResult {
  characters: AiVideoCharacterReference[];
  filePath: string;
  imageReferencesDir: string;
  generatedCount: number;
  skippedCount: number;
  failedCount: number;
}

export function sanitizeCharacterId(id: string): string {
  const sanitized = id
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return sanitized || 'character';
}

export function resolveCharacterReferencesFilePath(workDir: string): string {
  return path.join(workDir, CHARACTER_REFERENCES_FILENAME);
}

export function resolveImageReferencesDir(workDir: string): string {
  return path.join(workDir, IMAGE_REFERENCES_DIRNAME);
}

function buildCharacterReferencesFile(
  youtubeVideoId: string,
  characters: AiVideoCharacterReference[],
): AiVideoCharacterReferencesFile {
  return {
    youtubeVideoId,
    generatedAt: new Date().toISOString(),
    characterCount: characters.length,
    characters,
  };
}

export async function persistCharacterReferencesFile(
  workDir: string,
  youtubeVideoId: string,
  characters: AiVideoCharacterReference[],
): Promise<string> {
  await fs.mkdir(workDir, { recursive: true });
  const filePath = resolveCharacterReferencesFilePath(workDir);
  const payload = buildCharacterReferencesFile(youtubeVideoId, characters);
  await fs.writeFile(filePath, JSON.stringify(payload, null, 2), 'utf8');
  return filePath;
}

async function findExistingCharacterImage(
  imageReferencesDir: string,
  characterId: string,
): Promise<string | undefined> {
  const base = sanitizeCharacterId(characterId);
  for (const ext of IMAGE_EXTENSIONS) {
    const candidate = path.join(imageReferencesDir, `${base}${ext}`);
    if (await fileExists(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export async function resolveCharacterReferenceImagePaths(
  workDir: string,
  referenceIds: string[],
  onLog?: (msg: string) => void,
): Promise<string[]> {
  const imageReferencesDir = resolveImageReferencesDir(workDir);
  const paths: string[] = [];

  for (const id of referenceIds) {
    const trimmed = id.trim();
    if (!trimmed) continue;

    const found = await findExistingCharacterImage(imageReferencesDir, trimmed);
    if (found) {
      paths.push(path.resolve(found));
      continue;
    }

    const message = `[ai-video] Character reference image not found for id: ${trimmed}`;
    console.warn(message);
    onLog?.(message);
  }

  return paths;
}

/**
 * The character design prompt text. TODO(dynamic): the hard-coded branch is a temporary test for the senior
 * nutrition niche (see senior-nutrition-test-prompts.ts); drop it so only the prompt-set template remains.
 */
async function renderCharacterDesignPrompt(
  input: GenerateCharacterReferencesInput,
  transcriptJson: string,
): Promise<string> {
  const niche = input.detectedNiche ?? '';
  if (isSeniorNutritionTestNiche(input.nicheId)) return buildSeniorNutritionCharacterPrompt(transcriptJson, niche);
  return executePromptTemplate(input.language, input.promptKey ?? CREATE_CHARACTERS_DESIGN_PROMPT_KEY, [
    transcriptJson,
    input.visualStyle.rule,
    niche,
  ]);
}

async function generateCharacterPromptsViaLlm(
  input: GenerateCharacterReferencesInput,
  transcriptJson: string,
  log: (msg: string) => void,
): Promise<AiVideoCharacterReference[]> {
  const userPrompt = await renderCharacterDesignPrompt(input, transcriptJson);

  const profile = pickAiScenePromptChromeProfile();
  log(`[ai-video] Mở Chrome profile ${profile.name} cho character design...`);

  let lastReason = 'unknown error';
  let lastResponsePath: string | undefined;

  try {
    await llmBrowserService.open(profile.id, contentTaskProvider('scenePrompt'));

    for (let attempt = 1; attempt <= MAX_LLM_RETRIES; attempt += 1) {
      log(`[ai-video] Character design LLM attempt ${attempt}/${MAX_LLM_RETRIES}...`);
      try {
        const response = await llmBrowserService.chat(
          profile.id,
          contentTaskProvider('scenePrompt'),
          userPrompt,
          undefined,
          {
            submitWith: 'enter',
          },
        );

        const parsed = tryParseAiVideoCharacterResponse(response);
        if (parsed) {
          return parsed;
        }
        lastReason = 'invalid JSON or schema mismatch';
        lastResponsePath = await persistLlmParseFailure({
          outputDir: input.workDir,
          label: 'ai-character-design',
          attempt,
          reason: lastReason,
          response,
        });
      } catch (err) {
        lastReason = err instanceof Error ? err.message : 'unknown error';
      }
    }
  } finally {
    await chromeProfilesService.closeProfiles([profile.id]);
  }

  throw new AppError(
    `Character design prompt generation failed after ${MAX_LLM_RETRIES} attempts: ${lastReason}`,
    502,
    'AI_CHARACTER_PROMPT_FAILED',
    {
      reason: lastReason,
      ...(lastResponsePath ? { responsePath: lastResponsePath } : {}),
    },
  );
}

async function attachCharacterImagePaths(
  characters: AiVideoCharacterReference[],
  workDir: string,
  imageReferencesDir: string,
): Promise<AiVideoCharacterReference[]> {
  const attached: AiVideoCharacterReference[] = [];

  for (const character of characters) {
    const absolutePath = await findExistingCharacterImage(imageReferencesDir, character.id);
    if (!absolutePath) {
      attached.push(character);
      continue;
    }
    attached.push({
      ...character,
      path: path.relative(workDir, absolutePath).replace(/\\/g, '/'),
    });
  }

  return attached;
}

export interface GenerateCharacterReferenceImagesFromListInput {
  workDir: string;
  youtubeVideoId: string;
  characters: Array<{
    id: string;
    name: string;
    description?: string;
    prompt: string;
  }>;
  /** Meta only. Default `single`. */
  metaConcurrency?: MetaImageConcurrencyMode;
  /** Flow only. Main profiles in use by concurrent work (e.g. scene prompts); not used or closed here. */
  excludeFlowProfileIds?: string[];
  onLog?: (msg: string) => void;
}

/** Generate character reference images from a pre-built list (no LLM character design). */
export async function generateCharacterReferenceImagesFromList(
  input: GenerateCharacterReferenceImagesFromListInput,
): Promise<GenerateCharacterReferencesResult> {
  const log = (msg: string) => emitDetailLog(msg, input.onLog);

  const characters: AiVideoCharacterReference[] = input.characters.map(character => ({
    id: character.id.trim(),
    name: character.name.trim(),
    description: (character.description ?? character.name).trim(),
    prompt: character.prompt.trim(),
  }));

  for (const character of characters) {
    if (!character.id) {
      throw new AppError('Character id is required', 400, 'INVALID_INPUT');
    }
    if (!character.prompt) {
      throw new AppError(`Character ${character.id} has an empty prompt`, 400, 'INVALID_INPUT');
    }
  }

  const imageReferencesDir = resolveImageReferencesDir(input.workDir);
  await fs.mkdir(imageReferencesDir, { recursive: true });

  let skippedCount = 0;
  for (const character of characters) {
    if (await findExistingCharacterImage(imageReferencesDir, character.id)) {
      skippedCount += 1;
    }
  }

  let generatedCount = 0;
  let failedCount = 0;
  const metaConcurrency: MetaImageConcurrencyMode = input.metaConcurrency ?? 'single';

  if (characters.length > 0) {
    const imageProvider = promptsSettingsService.get().defaultReferenceImageProvider;
    const pendingCount = characters.length - skippedCount;
    log(
      `[ai-video] Generating ${pendingCount} character image(s) via ${imageProvider}` +
        (imageProvider === 'meta' ? ` mode=${metaConcurrency}` : '') +
        ` (${skippedCount} skipped) → ${imageReferencesDir}`,
    );

    if (pendingCount > 0) {
      const missing: AiVideoCharacterReference[] = [];
      for (const character of characters) {
        if (!(await findExistingCharacterImage(imageReferencesDir, character.id))) missing.push(character);
      }
      const result = await generateImageFiles(
        missing.map(character => ({
          id: sanitizeCharacterId(character.id),
          prompt: character.prompt,
          outputDir: imageReferencesDir,
        })),
        {
          provider: imageProvider,
          metaConcurrency,
          ...(input.excludeFlowProfileIds?.length ? { excludeFlowProfileIds: input.excludeFlowProfileIds } : {}),
          onLog: log,
        },
      );
      generatedCount = result.saved.length;
      failedCount = result.failed.length;
    }
  } else {
    log('[ai-video] No characters to generate images for');
  }

  const withPaths = await attachCharacterImagePaths(characters, input.workDir, imageReferencesDir);
  const filePath = await persistCharacterReferencesFile(input.workDir, input.youtubeVideoId, withPaths);
  log(`[ai-video] Character references saved → ${filePath}`);

  return {
    characters: withPaths,
    filePath,
    imageReferencesDir,
    generatedCount,
    skippedCount,
    failedCount,
  };
}

/** Step 1: character design prompts via LLM (no image generation). */
export async function generateCharacterPrompts(
  input: GenerateCharacterReferencesInput,
): Promise<AiVideoCharacterReference[]> {
  const log = (msg: string) => emitDetailLog(msg, input.onLog);

  const allCues = await loadTranscriptCuesFromSrt(input.subtitlePath);
  if (allCues.length === 0) {
    throw new AppError('No transcript cues available for character design', 400, 'INVALID_INPUT');
  }

  const overheadPrompt = await renderCharacterDesignPrompt(input, '');
  const overheadChars = overheadPrompt.length;
  const maxTranscriptChars = AI_VIDEO_CHARACTER_DESIGN_MAX_PROMPT_CHARS - overheadChars;

  if (maxTranscriptChars <= 0) {
    throw new AppError(
      `Character design prompt overhead (${overheadChars} chars) exceeds max ` +
        `${AI_VIDEO_CHARACTER_DESIGN_MAX_PROMPT_CHARS} chars — shorten visualStyle/niche or the template`,
      400,
      'PROMPT_BUDGET_EXCEEDED',
    );
  }

  const cues = clipTranscriptCuesToMaxChars(allCues, maxTranscriptChars);
  if (cues.length === 0) {
    throw new AppError(
      `First transcript cue alone exceeds remaining budget of ${maxTranscriptChars} chars ` +
        `(overhead ${overheadChars}/${AI_VIDEO_CHARACTER_DESIGN_MAX_PROMPT_CHARS})`,
      400,
      'PROMPT_BUDGET_EXCEEDED',
    );
  }

  const transcriptJson = JSON.stringify(cues);
  const lastCue = cues[cues.length - 1]!;
  log(
    `[ai-video] Character design prompt budget: overhead=${overheadChars}, ` +
      `transcriptMax=${maxTranscriptChars}, transcriptUsed=${transcriptJson.length}, ` +
      `cues=${cues.length}/${allCues.length} (through ${lastCue.startTime})`,
  );

  const characters = await generateCharacterPromptsViaLlm(input, transcriptJson, log);
  log(`[ai-video] Character design → ${characters.length} character(s)`);
  return characters;
}
