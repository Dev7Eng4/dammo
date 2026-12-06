import { srtTimestampToMs } from '../../../../infrastructure/subtitle/srt-utils.js';
import fs from 'node:fs';
import { mapPool } from '../../../../shared/async/map-pool.js';
import { AppError } from '../../../../shared/http/errors.js';
import { appSettingsService } from '../../../app-settings/app-settings.service.js';
import { chromeProfilesService } from '../../../chrome-profiles/chrome-profiles.service.js';
import { llmBrowserService } from '../../../llm-browser/text/text.service.js';
import { executePromptTemplate } from '../../../prompts/prompts.file-store.js';
import {
  buildSeniorNutritionScenePrompt,
  isSeniorNutritionTestNiche,
  seniorNutritionSceneCharactersJson,
} from './senior-nutrition-test-prompts.js';
import { persistLlmParseFailure } from '../meta/persist-llm-failure.js';
import type { ChromeProfile } from '../../../chrome-profiles/chrome-profiles.types.js';
import {
  generateCharacterPrompts,
  generateCharacterReferenceImagesFromList,
  type GenerateCharacterReferencesResult,
  resolveCharacterReferencesFilePath,
} from './ai-video-character-references.js';
import {
  promoteImageReferencesToChannelMascots,
  seedImageReferencesFromChannelMascots,
} from './ai-video-channel-mascots.js';
import { ensureChannelMascotProfile, findMascotScenePromptIssue } from './ai-video-mascot-profile.js';
import {
  findHostMascotShareIssue,
  hostMascotCharacter,
  placeHostMascotImage,
  resolveChannelMascotRole,
  resolveChannelNiche,
  withHostMascotCharacter,
} from './ai-video-mascot-role.js';
import { tryParseAiVideoSceneResponse } from './ai-video-scene-response.js';
import { chunkTranscriptByMaxSpan, prepareTranscriptDensityChunks } from './ai-video-transcript.js';
import { clipMarkInstructions, splitCuesByClipSchedule, type ClipBandKind } from './ai-video-clip-schedule.js';
import {
  AI_VIDEO_SCENE_PROMPT_TIMEOUT_MS,
  MASCOT_SCENES_PROMPT_KEY,
  resolveAiSceneDensityMaxSec,
  CREATE_CHARACTERS_DESIGN_PROMPT_KEY,
  VIDEO_IMAGE_PROMPT_KEY,
  VIDEO_IMAGE_WITH_REFERENCE_PROMPT_KEY,
  type AiSceneDensityMaxSec,
  type AiVideoDensityLevel,
} from './ai-video.constants.js';
import { findOverlappingScenes, persistAiScenePromptsFile } from './ai-video-scene-prompts-store.js';
import {
  clampAiScenePromptConcurrency,
  resolveAiScenePromptProfiles,
  resolveParallelScenePromptProfiles,
} from './ai-video-chrome-profile.js';
import { emitDetailLog } from '../video-log.js';
import type {
  AiVideoCharacterReference,
  AiVideoScenePrompt,
  GenerateAiVideoImagesInput,
  GenerateAiVideoImagesResult,
  GenerateAiVideoImagesWithCharactersResult,
  TranscriptCue,
} from './ai-video.types.js';
import { contentTaskProvider } from '../../../prompts/content-task.js';

const MAX_RETRIES = 3;

interface DensityChunkJob {
  density: AiVideoDensityLevel;
  chunkIndex: number;
  totalChunks: number;
  maxDurationSec: number;
  transcriptChunk: TranscriptCue[];
  /** Clip schedule band of this chunk: the LLM also marks its clip scenes. */
  clipBand?: ClipBandKind;
}

function createProfileBorrowPool(profileIds: string[]) {
  const free = [...profileIds];
  const waiters: Array<(id: string) => void> = [];

  async function acquire(): Promise<string> {
    const id = free.pop();
    if (id) return id;
    return new Promise(resolve => {
      waiters.push(resolve);
    });
  }

  function release(id: string): void {
    const next = waiters.shift();
    if (next) {
      next(id);
      return;
    }
    free.push(id);
  }

  return { acquire, release };
}

function buildDensityChunkJobs(
  chunks: {
    high: TranscriptCue[][];
    medium: TranscriptCue[][];
    low: TranscriptCue[][];
  },
  densityMaxSceneSec?: AiSceneDensityMaxSec,
): DensityChunkJob[] {
  const maxByDensity = resolveAiSceneDensityMaxSec(densityMaxSceneSec);
  const jobs: DensityChunkJob[] = [];
  const densities: AiVideoDensityLevel[] = ['high', 'medium', 'low'];

  for (const density of densities) {
    const densityChunks = chunks[density];
    densityChunks.forEach((transcriptChunk, chunkIndex) => {
      jobs.push({
        density,
        chunkIndex,
        totalChunks: densityChunks.length,
        maxDurationSec: maxByDensity[density],
        transcriptChunk,
      });
    });
  }

  return jobs;
}

const SCHEDULE_BAND_DENSITY: Record<ClipBandKind, AiVideoDensityLevel> = {
  intro: 'high',
  dense: 'high',
  sparse: 'medium',
  chapters: 'low',
};

/** LLM jobs for the clip schedule: each band of the video cut with its own max scene length and clip rule. */
function buildClipScheduleChunkJobs(cues: TranscriptCue[], totalDurationSec: number): DensityChunkJob[] {
  const jobs: DensityChunkJob[] = [];
  splitCuesByClipSchedule(cues, totalDurationSec).forEach(({ band, cues: bandCues }) => {
    const chunks = chunkTranscriptByMaxSpan(bandCues);
    chunks.forEach((transcriptChunk, chunkIndex) => {
      jobs.push({
        density: SCHEDULE_BAND_DENSITY[band.kind],
        chunkIndex,
        totalChunks: chunks.length,
        maxDurationSec: band.maxSceneSec,
        transcriptChunk,
        clipBand: band.kind,
      });
    });
  });
  return jobs;
}

/** Scene-prompt jobs: by the clip schedule when the channel uses it, else by density tiers. */
function buildScenePromptJobs(
  input: GenerateAiVideoImagesInput,
  prepared: Awaited<ReturnType<typeof prepareTranscriptDensityChunks>>,
  log: (msg: string) => void,
): DensityChunkJob[] {
  if (!input.clipSchedule) return buildDensityChunkJobs(prepared.chunks, input.densityMaxSceneSec);
  const cues = [...prepared.segments.high, ...prepared.segments.medium, ...prepared.segments.low];
  const bands = splitCuesByClipSchedule(cues, prepared.totalDurationSec);
  log(
    `[ai-video] Clip schedule: ${bands
      .map(({ band, cues: bandCues }) => `${band.label} ≤${band.maxSceneSec}s (${bandCues.length} cue(s))`)
      .join(', ')}`,
  );
  return buildClipScheduleChunkJobs(cues, prepared.totalDurationSec);
}

/** Tolerance for LLM rounding scene boundaries slightly past the chunk edges. */
const SCENE_RANGE_TOLERANCE_MS = 2_000;

/**
 * Detect a response that belongs to a different chunk — the signature of the browser
 * layer handing back a previous turn's answer, which parses as valid but duplicates scenes.
 */
function scenesOutsideChunkRange(
  scenes: AiVideoScenePrompt[],
  chunkStartMs: number,
  chunkEndMs: number,
): boolean {
  return scenes.some(scene => {
    const startMs = srtTimestampToMs(scene.startTime);
    return (
      startMs < chunkStartMs - SCENE_RANGE_TOLERANCE_MS ||
      startMs > chunkEndMs + SCENE_RANGE_TOLERANCE_MS
    );
  });
}

function resolvePlainScenePromptKey(input: GenerateAiVideoImagesInput): string {
  if (input.mascotProfile) return MASCOT_SCENES_PROMPT_KEY;
  const flow = input.sceneImageFlow;
  return flow?.mode === 'plain' ? flow.stepKeys[0]! : VIDEO_IMAGE_PROMPT_KEY;
}

/** [character design key, scene-with-references key] for the reference flow. */
function resolveReferenceFlowPromptKeys(input: GenerateAiVideoImagesInput): [string, string] {
  const flow = input.sceneImageFlow;
  if (flow?.mode === 'reference') return [flow.stepKeys[0]!, flow.stepKeys[1]!];
  return [CREATE_CHARACTERS_DESIGN_PROMPT_KEY, VIDEO_IMAGE_WITH_REFERENCE_PROMPT_KEY];
}

function describeSceneImageFlow(input: GenerateAiVideoImagesInput, keys: string[]): string {
  const flow = input.sceneImageFlow;
  const label = input.mascotProfile ? 'channel mascot' : flow ? `"${flow.setName}" (niche ${flow.niche})` : 'default';
  return `${label} → ${keys.join(' + ')}`;
}

async function executeScenePromptChunk(
  profileId: string,
  input: GenerateAiVideoImagesInput,
  job: DensityChunkJob,
  options?: {
    promptKey?: string;
    charactersJson?: string;
    requireReferences?: boolean;
  },
): Promise<AiVideoScenePrompt[]> {
  const promptKey = options?.promptKey ?? resolvePlainScenePromptKey(input);
  const niche = input.detectedNiche ?? '';
  const args: unknown[] = input.mascotProfile
    ? [JSON.stringify(job.transcriptChunk), input.visualStyle.rule, niche, job.maxDurationSec, input.mascotProfile]
    : options?.charactersJson !== undefined
      ? [
          JSON.stringify(job.transcriptChunk),
          input.visualStyle.rule,
          niche,
          job.maxDurationSec,
          options?.charactersJson ?? '[]',
        ]
      : [JSON.stringify(job.transcriptChunk), input.visualStyle.rule, niche, job.maxDurationSec];

  // TODO(dynamic): temporary hard-coded test for the senior nutrition niche; drop so only the prompt-set template remains.
  const templatePrompt =
    isSeniorNutritionTestNiche(input.nicheId) && options?.charactersJson !== undefined && !input.mascotProfile
      ? buildSeniorNutritionScenePrompt(
          JSON.stringify(job.transcriptChunk),
          niche,
          job.maxDurationSec,
          options.charactersJson,
        )
      : await executePromptTemplate(input.language, promptKey, args);
  const userPrompt = job.clipBand ? `${templatePrompt}${clipMarkInstructions(job.clipBand)}` : templatePrompt;

  const chunkStartMs = srtTimestampToMs(job.transcriptChunk[0].startTime);
  const chunkEndMs = srtTimestampToMs(job.transcriptChunk[job.transcriptChunk.length - 1].endTime);

  let lastReason = 'unknown error';
  let lastResponsePath: string | undefined;
  /** Mascot chunk that parsed but failed the mascot check; used when every attempt fails that check. */
  let lastMascotFallback: AiVideoScenePrompt[] | undefined;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt += 1) {
    input.onProgress?.({
      density: job.density,
      chunkIndex: job.chunkIndex,
      totalChunks: job.totalChunks,
      attempt,
    });

    try {
      const response = await llmBrowserService.chat(
        profileId,
        contentTaskProvider('scenePrompt'),
        userPrompt,
        undefined,
        {
          submitWith: 'enter',
          timeoutMs: AI_VIDEO_SCENE_PROMPT_TIMEOUT_MS,
        },
      );

      const parsed = tryParseAiVideoSceneResponse(response, {
        requireReferences: options?.requireReferences === true,
      });

      const inRange = parsed && !scenesOutsideChunkRange(parsed, chunkStartMs, chunkEndMs);
      const mascotIssue = !inRange
        ? null
        : input.mascotProfile
          ? findMascotScenePromptIssue(parsed)
          : input.hostMascot
            ? findHostMascotShareIssue(parsed, input.hostMascot.role)
            : null;
      if (inRange && !mascotIssue) {
        return parsed;
      }
      if (inRange && mascotIssue) {
        lastMascotFallback = parsed;
        emitDetailLog(
          `[ai-video] ${job.density} chunk ${job.chunkIndex + 1}/${job.totalChunks} attempt ${attempt}: ${mascotIssue} → asking again`,
          input.onLog,
        );
      }

      lastReason = mascotIssue
        ? `mascot check: ${mascotIssue}`
        : parsed
          ? 'scene timestamps outside chunk range (stale LLM response?)'
          : 'invalid JSON or schema mismatch';
      lastResponsePath = await persistLlmParseFailure({
        outputDir: input.workDir,
        label: `ai-scene-${job.density}-${job.chunkIndex}`,
        attempt,
        reason: lastReason,
        response,
      });
    } catch (err) {
      lastReason = err instanceof Error ? err.message : 'unknown error';
    }
  }

  if (lastMascotFallback) {
    emitDetailLog(
      `[ai-video] WARNING: ${job.density} chunk ${job.chunkIndex + 1}/${job.totalChunks} kept despite the ${lastReason}`,
      input.onLog,
    );
    return lastMascotFallback;
  }

  throw new AppError(
    `AI scene prompt generation failed for ${job.density} chunk ${job.chunkIndex + 1}/${job.totalChunks} after ${MAX_RETRIES} attempts: ${lastReason}`,
    502,
    'AI_SCENE_PROMPT_FAILED',
    {
      reason: lastReason,
      ...(lastResponsePath ? { responsePath: lastResponsePath } : {}),
    },
  );
}

async function generateScenePromptsFromJobs(
  input: GenerateAiVideoImagesInput,
  jobs: DensityChunkJob[],
  log: (msg: string) => void,
  options?: {
    promptKey?: string;
    charactersJson?: string;
    requireReferences?: boolean;
    profiles?: ChromeProfile[];
  },
): Promise<GenerateAiVideoImagesResult> {
  const requestedConcurrency = clampAiScenePromptConcurrency(
    appSettingsService.get().aiScenePromptConcurrency,
    1,
  );
  const profiles = options?.profiles ?? resolveAiScenePromptProfiles(requestedConcurrency);
  const profileIds = profiles.map(profile => profile.id);
  const provider = contentTaskProvider('scenePrompt');

  if (profiles.length < requestedConcurrency) {
    log(
      `[ai-video] Scene prompt concurrency clamped ${requestedConcurrency} → ${profiles.length} (available chat profiles)`,
    );
  }

  log(
    `[ai-video] Mở ${profiles.length} Chrome profile(s) cho scene prompts: ${profiles.map(p => p.name).join(', ')}...`,
  );

  const completedSlots: Array<AiVideoScenePrompt[] | undefined> = new Array(jobs.length);
  let checkpointChain: Promise<void> = Promise.resolve();

  const scheduleCheckpoint = (jobIndex: number, scenes: AiVideoScenePrompt[], job: DensityChunkJob) => {
    completedSlots[jobIndex] = scenes;
    checkpointChain = checkpointChain.then(async () => {
      const merged: AiVideoScenePrompt[] = [];
      for (const slot of completedSlots) {
        if (slot) merged.push(...slot);
      }

      const overlaps = findOverlappingScenes(merged);
      if (overlaps.length > 0) {
        const first = overlaps[0];
        log(
          `[ai-video] WARNING: ${overlaps.length} scene overlap sau ${job.density} chunk ${job.chunkIndex + 1}/${job.totalChunks} — scene #${first.index + 1} bắt đầu ${first.startTime} < ${first.previousEndTime} (nghi duplicate prompt)`,
        );
      }

      const savedPath = await persistAiScenePromptsFile(input.workDir, input.youtubeVideoId, merged);
      log(`[ai-video] Scene prompts checkpoint → ${savedPath} (${merged.length} scene(s))`);
    });
    return checkpointChain;
  };

  const { acquire, release } = createProfileBorrowPool(profileIds);

  try {
    await Promise.all(profileIds.map(id => llmBrowserService.open(id, provider)));

    const chunkResults = await mapPool(jobs, profiles.length, async (job, jobIndex) => {
      log(
        `[ai-video] LLM ${job.density} chunk ${job.chunkIndex + 1}/${job.totalChunks} (${job.transcriptChunk.length} cue(s), maxDuration=${job.maxDurationSec}s)...`,
      );

      const profileId = await acquire();
      try {
        const scenes = await executeScenePromptChunk(profileId, input, job, options);
        log(
          `[ai-video] ${job.density} chunk ${job.chunkIndex + 1}/${job.totalChunks} → ${scenes.length} scene(s)`,
        );
        await scheduleCheckpoint(jobIndex, scenes, job);
        return scenes;
      } finally {
        release(profileId);
      }
    });

    await checkpointChain;

    const allScenes = chunkResults.flat();
    const filePath = await persistAiScenePromptsFile(input.workDir, input.youtubeVideoId, allScenes);
    const clipMarks = allScenes.filter(scene => scene.clip).length;
    log(
      `[ai-video] Scene prompts saved → ${filePath} (${allScenes.length} scene(s)` +
        `${jobs.some(job => job.clipBand) ? `, ${clipMarks} marked for a clip by the LLM` : ''})`,
    );

    return { scenes: allScenes, filePath };
  } finally {
    await chromeProfilesService.closeProfiles(profileIds);
  }
}

export async function generateAiVideoImages(input: GenerateAiVideoImagesInput): Promise<GenerateAiVideoImagesResult> {
  const log = (msg: string) => emitDetailLog(msg, input.onLog);

  log(`[ai-video] useReferenceImage=false → flow ${describeSceneImageFlow(input, [resolvePlainScenePromptKey(input)])}`);

  const prepared = await prepareTranscriptDensityChunks(input.subtitlePath, input.audioPath, {
    maxTranscriptSec: input.maxTranscriptSec,
  });
  const jobs = buildScenePromptJobs(input, prepared, log);

  if (jobs.length === 0) {
    throw new AppError('No transcript chunks available for AI scene prompt generation', 400, 'INVALID_INPUT');
  }

  if (input.maxTranscriptSec != null && input.maxTranscriptSec > 0) {
    log(`[ai-video] Limiting scene prompts to first ${input.maxTranscriptSec}s of transcript`);
  }

  log(
    `[ai-video] Duration ${prepared.totalDurationSec.toFixed(1)}s → tier high=${prepared.tier.highDensity}% medium=${prepared.tier.mediumDensity}% low=${prepared.tier.lowDensity}%`,
  );
  log(
    `[ai-video] Transcript segments: high=${prepared.segments.high.length}, medium=${prepared.segments.medium.length}, low=${prepared.segments.low.length} cue(s)`,
  );
  log(
    `[ai-video] LLM chunks: high=${prepared.chunks.high.length}, medium=${prepared.chunks.medium.length}, low=${prepared.chunks.low.length}`,
  );

  return generateScenePromptsFromJobs(input, jobs, log);
}

export async function generateAiVideoImagesWithReference(
  input: GenerateAiVideoImagesInput,
): Promise<GenerateAiVideoImagesWithCharactersResult> {
  const log = (msg: string) => emitDetailLog(msg, input.onLog);

  const [characterDesignPromptKey, scenePromptKey] = resolveReferenceFlowPromptKeys(input);
  log(
    `[ai-video] useReferenceImage=true → flow ${describeSceneImageFlow(input, [characterDesignPromptKey, scenePromptKey])}`,
  );

  let characters = await generateCharacterPrompts({
    promptKey: characterDesignPromptKey,
    workDir: input.workDir,
    youtubeVideoId: input.youtubeVideoId,
    visualStyle: input.visualStyle,
    subtitlePath: input.subtitlePath,
    language: input.language,
    detectedNiche: input.detectedNiche,
    nicheId: input.nicheId,
    onLog: input.onLog,
  });
  if (input.hostMascot) {
    // The mascot is never redesigned: its channel image becomes image-references/mascot.* and it joins the cast.
    await placeHostMascotImage(input.channelId, input.workDir);
    characters = withHostMascotCharacter(
      characters,
      hostMascotCharacter(input.hostMascot.profile, input.hostMascot.role, input.hostMascot.channelNiche),
    );
    log(`[ai-video] Mascot added to the cast as ${input.hostMascot.role} (${characters.length - 1} human character(s))`);
  }

  const prepared = await prepareTranscriptDensityChunks(input.subtitlePath, input.audioPath, {
    maxTranscriptSec: input.maxTranscriptSec,
  });
  const jobs = buildScenePromptJobs(input, prepared, log);

  if (jobs.length === 0) {
    throw new AppError('No transcript chunks available for AI scene prompt generation', 400, 'INVALID_INPUT');
  }

  if (input.maxTranscriptSec != null && input.maxTranscriptSec > 0) {
    log(`[ai-video] Limiting scene prompts to first ${input.maxTranscriptSec}s of transcript`);
  }

  log(
    `[ai-video] Duration ${prepared.totalDurationSec.toFixed(1)}s → tier high=${prepared.tier.highDensity}% medium=${prepared.tier.mediumDensity}% low=${prepared.tier.lowDensity}%`,
  );
  log(
    `[ai-video] LLM chunks (with reference): high=${prepared.chunks.high.length}, medium=${prepared.chunks.medium.length}, low=${prepared.chunks.low.length}`,
  );

  // TODO(dynamic): the test branch sends { id, name, base_identity } only; drop it with senior-nutrition-test-prompts.ts.
  const charactersJson = isSeniorNutritionTestNiche(input.nicheId)
    ? seniorNutritionSceneCharactersJson(characters)
    : JSON.stringify(
        characters.map((character: AiVideoCharacterReference) => ({
          id: character.id,
          name: character.name,
          description: character.description,
        })),
      );

  const parallelProfiles = resolveParallelScenePromptProfiles(appSettingsService.get().aiScenePromptConcurrency);
  const excludeFlowProfileIds = parallelProfiles?.reservedFlowProfileIds ?? [];

  const runCharacterImages = async (): Promise<GenerateCharacterReferencesResult> => {
    const mascotSync = {
      channelId: input.channelId,
      workDir: input.workDir,
      characterIds: characters.map(character => character.id),
      onLog: input.onLog,
    };
    await seedImageReferencesFromChannelMascots(mascotSync);
    const result = await generateCharacterReferenceImagesFromList({
      workDir: input.workDir,
      youtubeVideoId: input.youtubeVideoId,
      characters,
      excludeFlowProfileIds,
      onLog: input.onLog,
    });
    await promoteImageReferencesToChannelMascots(mascotSync);
    return result;
  };
  const runScenePrompts = () =>
    generateScenePromptsFromJobs(input, jobs, log, {
      promptKey: scenePromptKey,
      charactersJson,
      requireReferences: true,
      ...(parallelProfiles ? { profiles: parallelProfiles.profiles } : {}),
    });

  let characterResult: GenerateCharacterReferencesResult;
  let sceneResult: GenerateAiVideoImagesResult;

  if (parallelProfiles) {
    log(
      `[ai-video] Character images + scene prompts running in parallel ` +
        `(scene profile(s): ${parallelProfiles.profiles.map(p => p.name).join(', ')}` +
        (parallelProfiles.reservedFlowProfileIds.length > 0 ? ', reserved from character images' : '') +
        ')',
    );
    const [characterSettled, sceneSettled] = await Promise.allSettled([runCharacterImages(), runScenePrompts()]);
    if (sceneSettled.status === 'rejected') throw sceneSettled.reason;
    if (characterSettled.status === 'rejected') throw characterSettled.reason;
    characterResult = characterSettled.value;
    sceneResult = sceneSettled.value;
  } else {
    log('[ai-video] No chat profile free from character images — character images then scene prompts (sequential)');
    characterResult = await runCharacterImages();
    sceneResult = await runScenePrompts();
  }

  log(
    '[ai-video] Character design + scene prompts ready (useReferenceImage=true). Continuing to scene image generation.',
  );

  return {
    ...sceneResult,
    characters: characterResult.characters,
    characterFilePath: characterResult.filePath,
    imageReferencesDir: characterResult.imageReferencesDir,
    pauseBeforeSceneImages: false,
  };
}

/**
 * Mascot channels: build (or reuse) the mascot profile and switch to the mascot scene template.
 * The reference flow is skipped — the mascot is the cast, and its image is the only reference.
 */
async function withChannelMascot(input: GenerateAiVideoImagesInput): Promise<GenerateAiVideoImagesInput> {
  const log = (msg: string) => emitDetailLog(msg, input.onLog);
  const mascotProfile = await ensureChannelMascotProfile(input.channelId, log);
  if (!mascotProfile) return input;
  const role = resolveChannelMascotRole(input.channelId);
  if (role !== 'lead') {
    // People carry this cluster's stories; the mascot hosts. Reference flow: a human cast plus the mascot.
    log(
      `[ai-video] Channel mascot role "${role}" for this cluster → reference flow: human cast for the story, ` +
        'the mascot joins the cast as host only',
    );
    return {
      ...input,
      useReferenceImage: true,
      hostMascot: { profile: mascotProfile, role, channelNiche: resolveChannelNiche(input.channelId) ?? input.nicheId },
    };
  }
  log(
    '[ai-video] Channel mascot found → scene prompts are written around the mascot (mascot_scenes template' +
      (input.useReferenceImage ? ', character design step skipped' : '') +
      ')',
  );
  return { ...input, mascotProfile, useReferenceImage: false };
}

/** Shared entry for AI / SI multi_image scene prompt generation. */
export async function generateAiScenePromptsForPipeline(
  pipelineInput: GenerateAiVideoImagesInput,
): Promise<GenerateAiVideoImagesResult & { pauseBeforeSceneImages: boolean; characters?: AiVideoCharacterReference[] }> {
  const mascotChecked = await withChannelMascot(pipelineInput);
  // TODO(dynamic): temporary test — the senior nutrition niche always uses the reference flow (character design +
  // scene prompts) with the hard-coded prompts in senior-nutrition-test-prompts.ts. Remove with that file.
  const input =
    isSeniorNutritionTestNiche(mascotChecked.nicheId) && !mascotChecked.mascotProfile
      ? { ...mascotChecked, useReferenceImage: true }
      : mascotChecked;
  if (input.useReferenceImage) {
    const result = await generateAiVideoImagesWithReference(input);
    return {
      scenes: result.scenes,
      filePath: result.filePath,
      pauseBeforeSceneImages: false,
      characters: result.characters,
    };
  }

  const result = await generateAiVideoImages(input);
  return {
    ...result,
    pauseBeforeSceneImages: false,
  };
}

/** One transcript span to cut into shorter scenes (a long scene being split). */
export interface ScenePromptSpan {
  cues: TranscriptCue[];
  /** Longest scene the LLM may cut from this span. */
  maxDurationSec: number;
}

function readExistingCharacters(workDir: string): AiVideoCharacterReference[] {
  try {
    const raw = JSON.parse(fs.readFileSync(resolveCharacterReferencesFilePath(workDir), 'utf8')) as {
      characters?: unknown;
    };
    return Array.isArray(raw.characters) ? (raw.characters as AiVideoCharacterReference[]) : [];
  } catch {
    return [];
  }
}

/**
 * Scene prompts for a few transcript spans only, with the channel's own scene template (mascot,
 * reference or plain), one LLM call per span on one chat profile. The reference flow reuses the
 * video's existing characters and never redesigns them. A span that fails comes back as null, so
 * one bad answer does not stop the others. Nothing is written to the scene file.
 */
export async function generateScenePromptsForSpans(
  pipelineInput: GenerateAiVideoImagesInput,
  spans: ScenePromptSpan[],
): Promise<Array<AiVideoScenePrompt[] | null>> {
  if (spans.length === 0) return [];
  const log = (msg: string) => emitDetailLog(msg, pipelineInput.onLog);
  const mascotChecked = await withChannelMascot(pipelineInput);
  const input =
    isSeniorNutritionTestNiche(mascotChecked.nicheId) && !mascotChecked.mascotProfile
      ? { ...mascotChecked, useReferenceImage: true }
      : mascotChecked;

  let options: { promptKey?: string; charactersJson?: string; requireReferences?: boolean } = {};
  if (input.useReferenceImage) {
    const characters = readExistingCharacters(input.workDir);
    if (characters.length > 0) {
      options = {
        promptKey: resolveReferenceFlowPromptKeys(input)[1],
        charactersJson: isSeniorNutritionTestNiche(input.nicheId)
          ? seniorNutritionSceneCharactersJson(characters)
          : JSON.stringify(
              characters.map(character => ({
                id: character.id,
                name: character.name,
                description: character.description,
              })),
            ),
        requireReferences: true,
      };
    } else {
      log('[ai-video] No character-references.json → splitting with the plain scene template');
    }
  }

  const profile = resolveAiScenePromptProfiles(1)[0];
  if (!profile) {
    throw new AppError('No chat profile available for scene prompts', 400, 'NO_CHAT_PROFILE');
  }
  const provider = contentTaskProvider('scenePrompt');
  log(`[ai-video] Split long scenes: ${spans.length} span(s) on profile ${profile.name}`);

  const results: Array<AiVideoScenePrompt[] | null> = [];
  try {
    await llmBrowserService.open(profile.id, provider);
    for (const [index, span] of spans.entries()) {
      const job: DensityChunkJob = {
        density: 'high',
        chunkIndex: index,
        totalChunks: spans.length,
        maxDurationSec: span.maxDurationSec,
        transcriptChunk: span.cues,
      };
      try {
        results.push(await executeScenePromptChunk(profile.id, input, job, options));
      } catch (err) {
        log(`[ai-video] Split span ${index + 1}/${spans.length} failed: ${err instanceof Error ? err.message : err}`);
        results.push(null);
      }
    }
  } finally {
    await chromeProfilesService.closeProfiles([profile.id]);
  }
  return results;
}
