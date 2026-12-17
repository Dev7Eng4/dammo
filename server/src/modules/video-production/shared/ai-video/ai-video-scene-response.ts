import type { LlmBrowserResponse } from '../../../llm-browser/core/types.js';
import { extractJsonText } from '../meta/meta-response.js';
import { stripSubtitleSpace } from './ai-video-full-frame.js';
import type { AiVideoCharacterReference, AiVideoScenePrompt } from './ai-video.types.js';

const SRT_TIMESTAMP_RE = /^\d{2}:\d{2}:\d{2}[,.]\d{3}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidTimestamp(value: unknown): value is string {
  return typeof value === 'string' && SRT_TIMESTAMP_RE.test(value.trim());
}

function parseReferenceIds(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }

  const references: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) {
      return null;
    }
    references.push(item.trim());
  }
  return references;
}

/** Chapter/section heading: no image prompt, no references; the title text becomes a text card. */
function validateTitleScene(value: Record<string, unknown>): AiVideoScenePrompt | null {
  const title = typeof value.title === 'string' ? value.title.trim() : '';
  if (!title) {
    return null;
  }

  if (!isValidTimestamp(value.startTime) || !isValidTimestamp(value.endTime)) {
    return null;
  }

  return {
    type: 'title',
    title,
    prompt: '',
    startTime: value.startTime.trim(),
    endTime: value.endTime.trim(),
    references: [],
  };
}

function validateScenePrompt(
  value: unknown,
  options?: { requireReferences?: boolean },
): AiVideoScenePrompt | null {
  if (!isRecord(value)) {
    return null;
  }

  if (value.type === 'title') {
    return validateTitleScene(value);
  }

  // Pictures fill the frame: a clause asking for room for subtitles is dropped (ai-video-full-frame.ts).
  const prompt = typeof value.prompt === 'string' ? stripSubtitleSpace(value.prompt.trim()) : '';
  if (!prompt) {
    return null;
  }

  if (!isValidTimestamp(value.startTime) || !isValidTimestamp(value.endTime)) {
    return null;
  }

  const base = { prompt, startTime: value.startTime.trim(), endTime: value.endTime.trim(), ...parseClipMark(value) };

  const requireReferences = options?.requireReferences === true;
  if (requireReferences || 'references' in value) {
    const references = parseReferenceIds(value.references);
    if (!references) {
      return null;
    }
    return { ...base, references };
  }

  return base;
}

/** Longest motion text kept from the LLM (the Flow prompt adds its own fixed rules around it). */
const MOTION_PROMPT_MAX_CHARS = 400;

/**
 * Optional clip mark the scene LLM adds under the clip schedule: `clip: true` and the motion for the
 * clip (`motionPrompt`, or `motion`). A motion without the mark still counts as a mark. Never fails the scene.
 */
function parseClipMark(value: Record<string, unknown>): Pick<AiVideoScenePrompt, 'clip' | 'motionPrompt'> {
  const rawMotion = typeof value.motionPrompt === 'string' ? value.motionPrompt : typeof value.motion === 'string' ? value.motion : '';
  const motionPrompt = rawMotion.replace(/\s+/g, ' ').trim().slice(0, MOTION_PROMPT_MAX_CHARS);
  const clip = value.clip === true || value.clip === 'true' || (value.clip === undefined && motionPrompt.length > 0);
  return clip ? { clip: true, ...(motionPrompt ? { motionPrompt } : {}) } : {};
}

export function tryParseAiVideoSceneResponse(
  response: LlmBrowserResponse,
  options?: { requireReferences?: boolean },
): AiVideoScenePrompt[] | null {
  const jsonText = extractJsonText(response);

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return null;
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    return null;
  }

  const scenes: AiVideoScenePrompt[] = [];
  for (const item of parsed) {
    const scene = validateScenePrompt(item, options);
    if (!scene) {
      return null;
    }
    scenes.push(scene);
  }

  return scenes;
}

function validateCharacterReference(value: unknown): AiVideoCharacterReference | null {
  if (!isRecord(value)) {
    return null;
  }

  const id = typeof value.id === 'string' ? value.id.trim() : '';
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  const description = typeof value.description === 'string' ? value.description.trim() : '';
  const prompt = typeof value.prompt === 'string' ? value.prompt.trim() : '';
  const baseIdentity = typeof value.base_identity === 'string' ? value.base_identity.trim() : '';

  if (!id || !name || !prompt) {
    return null;
  }

  return {
    id,
    name,
    description: description || baseIdentity,
    ...(baseIdentity ? { baseIdentity } : {}),
    prompt,
  };
}

export function tryParseAiVideoCharacterResponse(
  response: LlmBrowserResponse,
): AiVideoCharacterReference[] | null {
  const jsonText = extractJsonText(response);

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return null;
  }

  if (!Array.isArray(parsed)) {
    return null;
  }

  const characters: AiVideoCharacterReference[] = [];
  for (const item of parsed) {
    const character = validateCharacterReference(item);
    if (!character) {
      return null;
    }
    characters.push(character);
  }

  return characters;
}
