/**
 * Scene split skill (jp-psy-scene-split): Claude cuts the transcript into scenes by meaning and writes the
 * image prompts; this CLI gives it the material, checks the plan with the app's own rules, swaps it into the
 * video and asks the running server to draw the images (the server owns the Flow / Meta browser profiles).
 *
 *   npm run -s scene -- scan [channel|video] [--json]
 *   npm run -s scene -- info <video>
 *   npm run -s scene -- check <video> [plan.json]
 *   npm run -s scene -- apply <video> [plan.json]
 *   npm run -s scene -- draw <video>
 *   npm run -s scene -- restore <video>
 *
 * Not imported by main.ts: editing it never restarts the server.
 */
import fs from 'node:fs';
import path from 'node:path';
import { env } from '../config/env.js';
import { paths, youtubeChannelDir } from '../config/paths.js';
import { createYoutubeProductionDestination } from '../modules/video-production/adapters/youtube-production-destination.adapter.js';
import { promptsRepository } from '../modules/prompts/prompts.repository.js';
import { executePromptTemplate } from '../modules/prompts/prompts.file-store.js';
import { srtTimestampToMs } from '../infrastructure/subtitle/srt-utils.js';
import { loadTranscriptCuesFromSrt } from '../modules/video-production/shared/ai-video/ai-video-transcript.js';
import { tryParseAiVideoSceneResponse } from '../modules/video-production/shared/ai-video/ai-video-scene-response.js';
import { findSubtitleSpace, stripSubtitleSpace } from '../modules/video-production/shared/ai-video/ai-video-full-frame.js';
import { buildAiScenePromptsFile, findOverlappingScenes } from '../modules/video-production/shared/ai-video/ai-video-scene-prompts-store.js';
import { FALLBACK_MASCOT_PROFILE, findMascotScenePromptIssue } from '../modules/video-production/shared/ai-video/ai-video-mascot-profile.js';
import { CHANNEL_MASCOT_CHARACTER_ID, resolveChannelMascotImagePath } from '../modules/video-production/shared/ai-video/ai-video-channel-mascots.js';
import { clusterVisualPlan, MASCOT_ROLE_MAX_SHARE } from '../modules/brains/psy-clusters.js';
import {
  findHostMascotShareIssue,
  hostMascotCharacter,
  resolveChannelMascotRole,
  withHostMascotCharacter,
} from '../modules/video-production/shared/ai-video/ai-video-mascot-role.js';
import {
  CLIP_SCHEDULE_INTRO_SEC,
  CLIP_SCHEDULE_MAX_CLIP_SEC,
  CLIP_SCHEDULE_MIN_CLIP_SEC,
  clipScheduleMidSec as clipScheduleMid,
} from '../modules/video-production/shared/ai-video/ai-video-clip-schedule.js';
import {
  AI_SCENE_PROMPTS_FILENAME,
  AI_SLIDES_DIRNAME,
  AI_VIDEOS_DIRNAME,
  CHARACTER_REFERENCES_FILENAME,
  MASCOT_SCENES_PROMPT_KEY,
  VIDEO_IMAGE_PROMPT_KEY,
  VIDEO_IMAGE_WITH_REFERENCE_PROMPT_KEY,
} from '../modules/video-production/shared/ai-video/ai-video.constants.js';
import type { AiVideoScenePrompt, TranscriptCue } from '../modules/video-production/shared/ai-video/ai-video.types.js';
import { videoPrepareRepository } from '../modules/youtube-channels/video-prepare.repository.js';
import { youtubeChannelsRepository } from '../modules/youtube-channels/youtube-channels.repository.js';
import type { YoutubeChannel } from '../modules/youtube-channels/youtube-channels.types.js';
import { serverBusy } from './lib/channel-browser.js';
import {
  audioSpeed,
  chapterStarts,
  clock,
  fail,
  onScreen,
  PRODUCTION,
  r1,
  readJson,
  resolveScope,
  resolveVideo,
  serverRequest,
  serverUp,
  stamp,
  subtitlePath,
  type Timed,
  type VideoRef,
  writeJson,
} from './lib/production-video.js';

// ---------- pacing rules (seconds on screen, after audio speed) ----------
/** Each band: scenes starting before `untilSec` must stay within [min, max]. */
const PACE = [
  { untilSec: 30, min: 2.5, max: 6, label: 'mở đầu (0–30 giây)' },
  { untilSec: 180, min: 3, max: 8, label: '30 giây – 3 phút' },
  { untilSec: 600, min: 4, max: 12, label: '3–10 phút' },
  { untilSec: Infinity, min: 5, max: 15, label: 'sau phút 10' },
] as const;
/** A scene marked `hold` (a quiet, emotional beat) may run this long. */
const HOLD_MAX_SEC = 18;
/** At most this share of image scenes may be `hold`. */
const HOLD_MAX_SHARE = 0.1;
/** Below this a scene is a flash the eye cannot read: always an error. */
const HARD_MIN_SEC = 2;
/** Adjacent scene descriptions sharing this many words look like one picture twice. */
const SAME_PICTURE_JACCARD = 0.75;

const STATE_FILE = 'scene-split.json';
const BACKUP_DIR = 'scene-backup';
/** Files of the old scene set: moved together so the app never mixes old images with new timings. */
const SCENE_ARTIFACTS = [AI_SCENE_PROMPTS_FILENAME, AI_SLIDES_DIRNAME, AI_VIDEOS_DIRNAME, 'scenes-with-images.json', 'scenes-timing.srt'];
const WORK_ROOT = path.join(paths.dataDir, 'scene-skill');

// ---------- small helpers ----------
const quantile = (values: number[], q: number) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(q * (sorted.length - 1))]!;
};
const argv = process.argv.slice(2);
const has = (name: string) => argv.includes(`--${name}`);
// A video id may start with one "-", so only "--" marks a flag.
const positional = argv.filter(arg => !arg.startsWith('--'));
const [command, target, extra] = positional;
/** Narration cue that closes a sentence (●) or a clause (○): clean places to change the picture. */
const SENTENCE_END = /[。！？!?」』）)…]$/;
const CLAUSE_END = /[、，,]$/;
const cueText = (cue: TranscriptCue) => cue.text.replace(/\s+/g, '');
const endsSentence = (cue: TranscriptCue) => SENTENCE_END.test(cueText(cue));
const endsClause = (cue: TranscriptCue) => endsSentence(cue) || CLAUSE_END.test(cueText(cue));
const boundaryMark = (cue: TranscriptCue) => (endsSentence(cue) ? ' ●' : CLAUSE_END.test(cueText(cue)) ? ' ○' : '');

/**
 * `--clip-intro=60`: the video turns its first N seconds into motion clips (intro / interleaved mode).
 * A clip moves, so it may run 5–10 s (one Muse/Flow clip) instead of the 2.5–6 s a still image needs.
 */
const CLIP_INTRO_SEC = Number(argv.find(arg => arg.startsWith('--clip-intro='))?.split('=')[1]) || 0;
const CLIP_INTRO_PACE = { untilSec: CLIP_INTRO_SEC, min: 5, max: 10, label: `clip mở đầu (0–${CLIP_INTRO_SEC} giây)` } as const;

/**
 * Channels of type `ai_interleaved_video` follow the app's clip schedule (ai-video-clip-schedule.ts):
 * the first minute is all clips of 8–10 s (one scene = one clip), then 3–8 s until 3 min, 4–12 s until
 * the midpoint, 5–15 s after it. Set by useClipSchedule once the video's length is known.
 */
let clipScheduleMidSec: number | null = null;

function useClipSchedule(ref: VideoRef, totalSec: number): void {
  clipScheduleMidSec = ref.channel.reupAudioVideoType === 'ai_interleaved_video' ? clipScheduleMid(totalSec) : null;
}

function scheduleBand(startSec: number, midSec: number) {
  if (startSec < CLIP_SCHEDULE_INTRO_SEC) {
    return { min: CLIP_SCHEDULE_MIN_CLIP_SEC, max: CLIP_SCHEDULE_MAX_CLIP_SEC, label: 'clip 0–1 phút (mỗi cảnh là một clip 8–10 giây)' };
  }
  if (startSec < 180) return { min: 3, max: 8, label: '1–3 phút' };
  if (startSec < midSec) return { min: 4, max: 12, label: '3 phút – giữa video' };
  return { min: 5, max: 15, label: 'nửa sau' };
}

/**
 * A clip scene is one 8–10 s Veo clip in every band, also where still images stay shorter: shorter and
 * the app's planner swallows the next scene's picture into the clip; longer and the clip runs out.
 * The last half second may hold (same tolerance as the app's planner).
 */
const CLIP_SCENE_PACE = { min: CLIP_SCHEDULE_MIN_CLIP_SEC, max: CLIP_SCHEDULE_MAX_CLIP_SEC + 0.5, label: 'cảnh clip (8–10 giây)' } as const;
/** Clip scene shorter than this is an error (the planner would cover the next scene); 7.5–8 s only warns. */
const CLIP_SCENE_HARD_MIN_SEC = 7.5;
/** Clip marks on a channel without the clip schedule (mascot narrator scenes): jp-psy-motion's good window. */
const FREE_CLIP_PACE = { min: 6, max: 10.5, label: 'cảnh clip (6–10 giây)' } as const;
/** More clip marks than this on such a channel cost a lot of Flow credit (about 1 credit per second). */
const FREE_CLIP_MAX = 15;
/** The mascot greets the viewer / states the promise within this many seconds. */
const NARRATOR_OPENING_SEC = 60;
/** Host channels: below this share of image scenes the mascot no longer reads as the channel's narrator. */
const HOST_MIN_SHARE = 0.15;
/** Pictures Veo moves badly (same idea as STILL_RE in ai-video-clip-schedule.ts). */
const CLIP_STILL_RE =
  /\b(?:text|caption|signboard|calendar|chart|graph|diagram|infographic|numbers|crowd|many people|group of|audience|close-up of (?:the |his |her |their )?hands?|fingers?)\b/i;
/**
 * Gap between clip starts per band, in seconds (ai-video-clip-schedule.ts): 1–3 min one every 20–30 s,
 * 3 min – midpoint one every 45–90 s. A little slack before warning.
 */
const CLIP_GAPS = [
  { untilSec: 180, min: 15, max: 40, label: '1–3 phút (khoảng 20–30 giây một clip)' },
  { untilSec: Infinity, min: 40, max: 100, label: '3 phút – giữa video (khoảng 45–90 giây một clip)' },
] as const;

/** Seconds from which a `hold` scene may run long (never inside the clip intro). */
const holdFromSec = () => Math.max(30, CLIP_INTRO_SEC, clipScheduleMidSec !== null ? CLIP_SCHEDULE_INTRO_SEC : 0);

function band(startSec: number) {
  if (clipScheduleMidSec !== null) return scheduleBand(startSec, clipScheduleMidSec);
  if (startSec < CLIP_INTRO_SEC) return CLIP_INTRO_PACE;
  return PACE.find(entry => startSec < entry.untilSec)!;
}

function paceStats(timed: Timed[]) {
  const shown = timed.map(entry => entry.shownSec);
  const body = timed.filter(entry => entry.startSec >= 180).map(entry => entry.shownSec);
  return {
    scenes: timed.length,
    median: r1(quantile(shown, 0.5)),
    p90: r1(quantile(shown, 0.9)),
    bodyMedian: r1(quantile(body, 0.5)),
    over12: timed.length ? Math.round((shown.filter(sec => sec > 12).length / timed.length) * 100) : 0,
    longest: r1(Math.max(0, ...shown)),
  };
}

// ---------- prompt flow (same choice as scene-assets.step + withChannelMascot) ----------
interface Flow {
  mode: 'plain' | 'mascot' | 'reference';
  key: string;
  setName: string;
  rules: string;
  /** Fixed text the plan writes as {{NAME}}; `required` blocks must be in every image prompt. */
  blocks: Array<{ name: string; text: string; required: boolean }>;
  forbidden: string[];
  characters: Array<{ id: string; name?: string; description?: string }>;
  /** Reference flow where the channel mascot is in the cast as host / rare guest (cluster plan). */
  hostRole?: 'host' | 'rare';
}

const TRANSCRIPT_PLACEHOLDER = '(transcript: xem cues.txt, đã đánh số từng câu)';
const DURATION_PLACEHOLDER = '«theo luật nhịp của skill, không theo số này»';

async function resolveFlow(ref: VideoRef): Promise<Flow> {
  const destination = await createYoutubeProductionDestination(ref.channel);
  if (!destination.visualStyle) fail('Kênh chưa chọn phong cách hình (reupAudioVisualStyleId): app cũng không tạo cảnh được.');
  const niche = readJson(path.join(ref.dir, 'video-meta.json'))?.detected_niche?.trim?.() ?? '';
  const style = destination.visualStyle!.rule;
  const mascotImage = await resolveChannelMascotImagePath(ref.channel.id);
  const flowSet = promptsRepository.findImageSceneFlow(destination.niche, destination.useReferenceImage === true);

  let mode: Flow['mode'] = 'plain';
  let key = flowSet?.mode === 'plain' ? flowSet.stepKeys[0]! : VIDEO_IMAGE_PROMPT_KEY;
  let args: unknown[] = [TRANSCRIPT_PLACEHOLDER, style, niche, DURATION_PLACEHOLDER];
  let characters: Flow['characters'] = [];
  let hostRole: Flow['hostRole'];
  const extraBlocks: Flow['blocks'] = [];

  // Cluster plan (psy-clusters.ts): host / rare mascot channels use the reference flow with the mascot in the cast.
  const mascotRole = mascotImage ? resolveChannelMascotRole(ref.channel.id) : 'lead';
  if (mascotImage && mascotRole === 'lead') {
    mode = 'mascot';
    key = MASCOT_SCENES_PROMPT_KEY;
    const stored = readJson(path.join(youtubeChannelDir(ref.channel.id), 'mascot-profile.json'));
    const profile = stored?.profile?.identityPhrase ? stored.profile : FALLBACK_MASCOT_PROFILE;
    args = [...args, profile];
    // mascot_scenes formula: [identity] + … + [style] + this tail.
    const styleText = String(profile.styleRule).replace(/[.\s]+$/, '');
    extraBlocks.push(
      { name: 'MASCOT', text: profile.identityPhrase, required: false },
      { name: 'STYLE', text: `${styleText}, single illustration, one scene, no text, no character sheet, no multiple poses of the same character`, required: true },
    );
  } else if (destination.useReferenceImage || mascotImage) {
    mode = 'reference';
    const referenceFlow = promptsRepository.findImageSceneFlow(destination.niche, true);
    key = referenceFlow?.mode === 'reference' ? referenceFlow.stepKeys[1]! : VIDEO_IMAGE_WITH_REFERENCE_PROMPT_KEY;
    const stored = readJson(path.join(ref.dir, CHARACTER_REFERENCES_FILENAME));
    const list: any[] = Array.isArray(stored) ? stored : (stored?.characters ?? []);
    characters = list.filter(item => typeof item?.id === 'string').map(item => ({ id: item.id, name: item.name, description: item.description }));
    if (mascotImage && mascotRole !== 'lead') {
      // Videos made before the cluster plan have no mascot in their cast: add it the way the app does.
      const stored = readJson(path.join(youtubeChannelDir(ref.channel.id), 'mascot-profile.json'));
      const profile = stored?.profile?.identityPhrase ? stored.profile : FALLBACK_MASCOT_PROFILE;
      const mascot = hostMascotCharacter(profile, mascotRole, destination.niche);
      characters = withHostMascotCharacter(characters as any, mascot).map(item => ({ id: item.id, name: item.name, description: item.description }));
      extraBlocks.push({ name: 'MASCOT', text: profile.identityPhrase, required: false });
      hostRole = mascotRole;
    }
    if (characters.filter(item => item.id !== CHANNEL_MASCOT_CHARACTER_ID).length === 0) {
      fail(`Kênh dùng ảnh tham chiếu${mascotImage ? ' (mascot chỉ dẫn chuyện theo cụm)' : ''} nhưng video chưa có ${CHARACTER_REFERENCES_FILENAME}: tạo nhân vật bằng app trước.`);
    }
    args = [...args, JSON.stringify(characters)];
  }

  const rules = await executePromptTemplate(destination.language, key, args);
  const blocks = [...rules.matchAll(/^([A-Z][A-Z ]*BLOCK)[^\n]*nguyên văn[^\n]*:\s*\n\s*"([^"]+)"/gm)].map(match => ({ name: match[1]!.trim(), text: match[2]!.trim(), required: true }));
  blocks.push(...extraBlocks);
  // A style rule that still asks for room for subtitles must not carry it into every scene.
  for (const block of blocks) block.text = stripSubtitleSpace(block.text);
  const forbiddenLine = /TỪ CẤM[^\n]*\n([^\n]+)/.exec(rules)?.[1] ?? '';
  const forbidden = forbiddenLine
    .split(/[,.]/)
    .map(word => word.trim().toLowerCase())
    .filter(word => /^[a-z0-9][a-z0-9 -]*$/.test(word));
  const setName = mascotImage ? (mascotRole === 'lead' ? 'mascot' : `mascot-${mascotRole}`) : (flowSet?.setName ?? 'default');
  return { mode, key, setName, rules, blocks, forbidden, characters, ...(hostRole ? { hostRole } : {}) };
}

// ---------- plan ----------
interface PlanScene {
  from: number;
  to: number;
  prompt?: string;
  title?: string;
  hold?: boolean;
  beat?: string;
  references?: string[];
  /** Clip schedule channels: this scene becomes a clip (the app's planner takes it first). */
  clip?: boolean;
  /** English motion for the scene's clip; implies `clip`. */
  motion?: string;
}

function workDir(ref: VideoRef) {
  return path.join(WORK_ROOT, ref.channel.id, ref.videoId);
}

/** plan.json, or plan-01.json, plan-02.json… joined in name order (long videos are written in parts). */
function planFiles(ref: VideoRef, file: string | undefined): string[] {
  if (file) return [path.resolve(file)];
  const dir = workDir(ref);
  if (fs.existsSync(path.join(dir, 'plan.json'))) return [path.join(dir, 'plan.json')];
  const parts = fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => /^plan-\d+\.json$/.test(name)).sort() : [];
  if (parts.length === 0) fail(`Chưa có kế hoạch: ${path.join(dir, 'plan.json')} (hoặc plan-01.json, plan-02.json…)`);
  return parts.map(name => path.join(dir, name));
}

function loadPlan(ref: VideoRef, file: string | undefined): PlanScene[] {
  const scenes: PlanScene[] = [];
  for (const planFile of planFiles(ref, file)) {
    const data = readJson(planFile);
    if (!data) fail(`Không đọc được kế hoạch (JSON hỏng?): ${planFile}`);
    const list = Array.isArray(data) ? data : data.scenes;
    if (!Array.isArray(list)) fail(`Kế hoạch không có "scenes": ${planFile}`);
    scenes.push(...list);
  }
  if (scenes.length === 0) fail('Kế hoạch không có cảnh nào.');
  return scenes;
}

function expand(prompt: string, flow: Flow): string {
  let text = prompt;
  for (const block of flow.blocks) text = text.replaceAll(`{{${block.name}}}`, block.text);
  return text.replace(/\s+/g, ' ').trim();
}

function scenePart(prompt: string, flow: Flow): string {
  let text = prompt;
  for (const block of flow.blocks) text = text.replace(block.text, ' ');
  return text.trim();
}

const words = (text: string) => new Set(text.toLowerCase().match(/[a-z]+/g)?.filter(word => word.length > 3) ?? []);
function jaccard(a: Set<string>, b: Set<string>) {
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / Math.max(1, a.size + b.size - shared);
}

interface CheckResult {
  passed: boolean;
  errors: string[];
  warnings: string[];
  scenes: AiVideoScenePrompt[];
  stats: ReturnType<typeof paceStats>;
}

/** True when an image scene shows the channel mascot (host / rare: listed in references; lead: the identity block). */
function sceneShowsMascot(scene: AiVideoScenePrompt, flow: Flow): boolean {
  if (scene.type === 'title') return false;
  if (flow.hostRole) return scene.references?.includes(CHANNEL_MASCOT_CHARACTER_ID) === true;
  const block = flow.blocks.find(item => item.name === 'MASCOT');
  return flow.mode === 'mascot' && Boolean(block) && scene.prompt.includes(block!.text);
}

/**
 * The mascot as the channel's narrator: it greets the viewer near the start, opens chapters (host) and says
 * goodbye at the end. The share checks only cap the mascot; without these a video can lose it altogether.
 * Host: opening and closing are errors, chapter starts and a low share are warnings. Lead / rare: warnings.
 */
function narratorSceneIssues(
  plan: PlanScene[],
  scenes: AiVideoScenePrompt[],
  flow: Flow,
  timed: Timed[],
  chapterCues: number[],
  partial: boolean,
): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const role = flow.hostRole ?? (flow.mode === 'mascot' ? 'lead' : null);
  if (!role || scenes.length === 0) return { errors, warnings };
  const shows = scenes.map(scene => sceneShowsMascot(scene, flow));
  const images = scenes.map((scene, index) => ({ scene, index })).filter(({ scene }) => scene.type !== 'title');
  // A rare guest may be left out entirely.
  if (role === 'rare' && !shows.some(Boolean)) return { errors, warnings };
  const label = role === 'host' ? 'mascot dẫn chuyện' : role === 'rare' ? 'mascot khách mời' : 'mascot';
  const report = (message: string) => (role === 'host' ? errors : warnings).push(message);
  const startSec = (index: number) => timed[index]?.startSec ?? Infinity;

  const reachedOpening = !partial || (timed.at(-1)?.startSec ?? 0) >= NARRATOR_OPENING_SEC;
  if (reachedOpening && !images.some(({ index }) => startSec(index) < NARRATOR_OPENING_SEC && shows[index])) {
    report(`${label}: ${NARRATOR_OPENING_SEC} giây đầu không có cảnh mascot chào / giới thiệu video (sau hook, ở câu chào hay lời hứa của kênh)`);
  }
  if (!partial) {
    const closing = images.slice(-2);
    if (closing.length && !closing.some(({ index }) => shows[index])) report(`${label}: 2 cảnh cuối không có mascot (cảnh kết, chào tạm biệt người xem)`);
  }
  if (role !== 'host') return { errors, warnings };

  for (const cue of chapterCues) {
    if (cue === 0) continue;
    const first = plan.findIndex(scene => scene.from - 1 <= cue && cue <= scene.to - 1);
    if (first < 0) continue;
    const opening = images.filter(({ index }) => index >= first).slice(0, 2);
    if (opening.length === 2 && !opening.some(({ index }) => shows[index])) {
      warnings.push(`cảnh ${first + 1}: đầu chương mà 2 cảnh đầu không có mascot (mascot mở chương, giới thiệu điều sắp kể)`);
    }
  }
  if (!partial && images.length >= 8) {
    const count = images.filter(({ index }) => shows[index]).length;
    if (count / images.length < HOST_MIN_SHARE) {
      warnings.push(`${label}: chỉ ${count}/${images.length} cảnh có mascot (nên 20–35%): thêm ở đầu chương, đoạn giải thích nghiên cứu, câu mời bình luận / đăng ký`);
    }
  }
  return { errors, warnings };
}

function checkPlan(
  plan: PlanScene[],
  cues: TranscriptCue[],
  flow: Flow,
  speed: number,
  partial = false,
  chapterCues: number[] = [],
): CheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const scenes: AiVideoScenePrompt[] = [];
  const at = (index: number) => `cảnh ${index + 1}`;

  // Coverage: every cue in exactly one scene, in order.
  let expected = 1;
  plan.forEach((scene, index) => {
    if (!Number.isInteger(scene.from) || !Number.isInteger(scene.to) || scene.from > scene.to) {
      errors.push(`${at(index)}: from/to không hợp lệ (${scene.from}–${scene.to})`);
      return;
    }
    if (scene.from !== expected) errors.push(`${at(index)}: bắt đầu ở câu ${scene.from}, phải là câu ${expected} (${scene.from > expected ? 'bỏ sót' : 'chồng'} câu)`);
    expected = scene.to + 1;
    if (scene.to > cues.length) errors.push(`${at(index)}: câu ${scene.to} vượt quá ${cues.length} câu`);
  });
  if (!partial && expected !== cues.length + 1 && expected <= cues.length) errors.push(`kế hoạch dừng ở câu ${expected - 1}, transcript có ${cues.length} câu`);
  if (errors.length) return { passed: false, errors, warnings, scenes, stats: paceStats([]) };

  const characterIds = new Set(flow.characters.map(item => item.id));
  plan.forEach((scene, index) => {
    const startTime = cues[scene.from - 1]!.startTime;
    const endTime = cues[scene.to - 1]!.endTime;
    if (scene.title !== undefined) {
      if (!scene.title.trim()) errors.push(`${at(index)}: cảnh tiêu đề thiếu chữ`);
      scenes.push({ type: 'title', title: scene.title.trim(), prompt: '', startTime, endTime, references: [] });
      return;
    }
    const prompt = expand(scene.prompt ?? '', flow);
    if (!prompt) {
      errors.push(`${at(index)}: thiếu prompt`);
      return;
    }
    if (/[぀-ヿ㐀-鿿]|[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i.test(prompt)) errors.push(`${at(index)}: prompt phải viết tiếng Anh`);
    if (/\{\{[^}]+\}\}/.test(prompt)) errors.push(`${at(index)}: còn ${/\{\{[^}]+\}\}/.exec(prompt)![0]} chưa thay được (tên khối sai?)`);
    for (const block of flow.blocks) if (block.required && !prompt.includes(block.text)) errors.push(`${at(index)}: thiếu ${block.name} nguyên văn (viết {{${block.name}}})`);
    const subtitleSpace = findSubtitleSpace(prompt);
    if (subtitleSpace.length) errors.push(`${at(index)}: ảnh phải kín khung, bỏ cụm chừa chỗ phụ đề "${subtitleSpace[0]}"`);
    const part = scenePart(prompt, flow);
    const banned = flow.forbidden.find(word => new RegExp(`\\b${word.replace(/[-]/g, '\\-')}\\b`, 'i').test(part));
    if (banned) errors.push(`${at(index)}: phần cảnh dùng từ cấm "${banned}"`);
    const mascotBlock = flow.blocks.find(block => block.name === 'MASCOT');
    if (flow.mode === 'mascot' && mascotBlock && prompt.includes(mascotBlock.text) && !prompt.startsWith(mascotBlock.text)) errors.push(`${at(index)}: cảnh có mascot phải BẮT ĐẦU bằng {{MASCOT}}`);
    if (mascotBlock && prompt.split(mascotBlock.text).length > 2) errors.push(`${at(index)}: mascot xuất hiện 2 lần trong một cảnh`);
    if (part.length < 120) warnings.push(`${at(index)}: phần mô tả cảnh ngắn (${part.length} ký tự), dễ ra ảnh chung chung`);
    const entry: AiVideoScenePrompt = { prompt, startTime, endTime };
    // Clip mark (clip schedule): the planner takes marked scenes first and the clip uses this motion.
    const motion = scene.motion?.replace(/\s+/g, ' ').trim() ?? '';
    // Clip schedule: every scene of the first minute is a clip, so it needs its own motion.
    const inClipIntro = clipScheduleMidSec !== null && srtTimestampToMs(startTime) / 1_000 / speed < CLIP_SCHEDULE_INTRO_SEC;
    if (scene.clip || motion || inClipIntro) {
      entry.clip = true;
      if (motion) entry.motionPrompt = motion;
      else if (inClipIntro) errors.push(`${at(index)}: 0–1 phút mọi cảnh là clip, cần "motion"`);
      else warnings.push(`${at(index)}: "clip" nhưng thiếu "motion": clip sẽ dùng chuyển động chung chung`);
      // "no text, no letters…" in the style tail is not text in the picture.
      const affirmed = part.replace(/\b(?:no|without|avoid)\s+(?:[a-z-]+\s+){0,2}?[a-z-]+(?:\s*,\s*(?:no\s+)?[a-z-]+)*/gi, ' ');
      const still = CLIP_STILL_RE.exec(affirmed)?.[0];
      if (still) warnings.push(`${at(index)}: cảnh clip có thứ Veo làm chuyển động kém (chữ, lịch, biểu đồ, đông người, cận tay): "${still}"`);
      if (motion && (motion.length < 25 || motion.length > 400)) warnings.push(`${at(index)}: "motion" nên dài 25–400 ký tự`);
      if (/[぀-ヿ㐀-鿿]|[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i.test(motion)) errors.push(`${at(index)}: "motion" phải viết tiếng Anh`);
      if (/\b(?:zoom|pan|camera|dolly)\b/i.test(motion)) warnings.push(`${at(index)}: "motion" nhắc máy quay, app đã tự lo phần máy quay`);
    }
    if (flow.mode === 'reference') {
      // [] is valid (the channel rule: "no listed character in the scene → references []"); the key itself is required.
      if (!Array.isArray(scene.references)) errors.push(`${at(index)}: luồng tham chiếu cần "references" (id nhân vật: ${[...characterIds].join(', ')}, hoặc [] khi cảnh không có ai trong danh sách)`);
      const refs = (scene.references ?? []).filter(id => characterIds.has(id));
      const unknown = (scene.references ?? []).filter(id => !characterIds.has(id));
      if (unknown.length) errors.push(`${at(index)}: id nhân vật không có: ${unknown.join(', ')}`);
      entry.references = refs;
    }
    scenes.push(entry);
  });

  if (flow.mode === 'reference') {
    const images = scenes.filter(scene => scene.type !== 'title');
    const bare = images.filter(scene => !scene.references?.length).length;
    if (images.length && bare / images.length > 0.4) warnings.push(`${bare}/${images.length} cảnh không có nhân vật tham chiếu: nhân vật chính dễ lệch mặt giữa các cảnh`);
    if (flow.hostRole) {
      const issue = findHostMascotShareIssue(scenes, flow.hostRole);
      if (issue) errors.push(`mascot ${flow.hostRole === 'host' ? 'dẫn chuyện' : 'khách mời'}: ${issue}`);
      const mascotBlock = flow.blocks.find(block => block.name === 'MASCOT');
      scenes.forEach((scene, index) => {
        if (scene.references?.includes(CHANNEL_MASCOT_CHARACTER_ID) && mascotBlock && !scene.prompt.includes(mascotBlock.text)) {
          warnings.push(`${at(index)}: có "mascot" trong references nhưng prompt không có {{MASCOT}}`);
        }
      });
    }
  }

  // The app's own parser must accept the result exactly as the LLM path would.
  const parsed = tryParseAiVideoSceneResponse({ content: JSON.stringify(scenes), codeBlocks: [] } as any, { requireReferences: flow.mode === 'reference' });
  if (!parsed && errors.length === 0) errors.push('bộ đọc cảnh của app không nhận kế hoạch này');
  for (const overlap of findOverlappingScenes(scenes)) errors.push(`${at(overlap.index)}: chồng giờ với cảnh trước`);

  if (flow.mode === 'mascot') {
    const issue = findMascotScenePromptIssue(scenes);
    if (issue) errors.push(`mascot: ${issue}`);
    // The app checks chunk by chunk; long stretches without the mascot fail there too.
    for (let i = 0; i + 10 <= scenes.length; i += 10) {
      const windowIssue = findMascotScenePromptIssue(scenes.slice(i, i + 10));
      if (windowIssue) warnings.push(`mascot, cảnh ${i + 1}–${i + 10}: ${windowIssue}`);
    }
  }

  const narrator = narratorSceneIssues(plan, scenes, flow, onScreen(scenes, speed), chapterCues, partial);
  errors.push(...narrator.errors);
  warnings.push(...narrator.warnings);

  // Clip marks without the clip schedule (mascot narrator scenes): jp-psy-motion makes them, each costs credit.
  if (clipScheduleMidSec === null) {
    const marked = scenes.filter(scene => scene.clip).length;
    if (marked > FREE_CLIP_MAX) warnings.push(`${marked} cảnh "clip": quá ${FREE_CLIP_MAX} clip (khoảng 1 credit Flow mỗi giây), chỉ giữ cảnh mở, đầu chương, kết và vài khoảnh khắc mạnh`);
  }

  // A picture changing mid-sentence reads as a jump cut.
  const midSentence = plan
    .map((scene, index) => ({ scene, index }))
    .filter(({ scene, index }) => index + 1 < plan.length && !endsClause(cues[scene.to - 1]!))
    .map(({ index }) => index + 1);
  // Subtitles cut into fragments with no punctuation give nothing to check against.
  const punctuated = cues.filter(endsClause).length / Math.max(1, cues.length);
  if (midSentence.length && punctuated > 0.3) {
    const share = midSentence.length / Math.max(1, plan.length - 1);
    const list = `${midSentence.slice(0, 15).join(', ')}${midSentence.length > 15 ? '…' : ''}`;
    if (share > 0.1) errors.push(`${midSentence.length} cảnh đổi ảnh giữa câu (câu cuối không có ● hay ○): ${list}`);
    else warnings.push(`${midSentence.length} cảnh đổi ảnh giữa câu, chỉ nên khi câu quá dài: ${list}`);
  }

  // Pacing. In a partial plan the last scene's length is unknown (the next scene is not written yet).
  const timed = onScreen(scenes, speed);
  if (partial && timed.length) timed.pop();
  const imageCount = scenes.filter(scene => scene.type !== 'title').length;
  const holds = plan.filter((scene, index) => scene.hold && scenes[index]?.type !== 'title').length;
  if (holds > Math.ceil(imageCount * HOLD_MAX_SHARE)) errors.push(`${holds} cảnh "hold", tối đa ${Math.ceil(imageCount * HOLD_MAX_SHARE)} (10%)`);
  timed.forEach((entry, index) => {
    const scene = plan[index]!;
    const isClip = clipScheduleMidSec !== null && scenes[index]?.clip === true;
    // Without the clip schedule a marked scene is still sized for its clip (6–10 s), in any band.
    const isFreeClip = clipScheduleMidSec === null && scenes[index]?.clip === true;
    const rule = isClip ? CLIP_SCENE_PACE : isFreeClip ? FREE_CLIP_PACE : band(entry.startSec);
    // TTS subtitles split numbers into sub-second fragments ("75", "8"): they ride along, the scene is still one sentence.
    const single =
      cues
        .slice(scene.from - 1, scene.to)
        .filter(cue => srtTimestampToMs(cue.endTime) - srtTimestampToMs(cue.startTime) >= 1000).length <= 1;
    const where = `${at(index)} (${clock(entry.startSec)}, ${r1(entry.shownSec)}s)`;
    if (entry.shownSec < HARD_MIN_SEC) errors.push(`${where}: quá ngắn, gộp với câu bên cạnh`);
    // Only an error when taking the next cue still fits a clip: ASR transcripts with ~3.7 s cues can leave no 7.5–10.5 s cut,
    // and the app's planner then keeps the short clip too (it never spans past 10 s).
    else if (isClip && entry.shownSec < CLIP_SCENE_HARD_MIN_SEC && !(cues[scene.to] && entry.shownSec + (srtTimestampToMs(cues[scene.to]!.endTime) - srtTimestampToMs(cues[scene.to]!.startTime)) / 1000 / speed <= CLIP_SCENE_PACE.max))
      warnings.push(`${where}: ${rule.label} ngắn hơn ${CLIP_SCENE_HARD_MIN_SEC}s nhưng gộp câu sau thì quá ${CLIP_SCENE_PACE.max}s: không cắt tốt hơn được`);
    else if (isClip && entry.shownSec < CLIP_SCENE_HARD_MIN_SEC) {
      // The app only swallows the next scene into a short clip when the joined window still fits a clip.
      const next = timed[index + 1];
      if (next && scenes[index + 1]?.type !== 'title' && entry.shownSec + next.shownSec <= CLIP_SCENE_PACE.max) {
        errors.push(`${where}: ${rule.label} ngắn hơn ${CLIP_SCENE_HARD_MIN_SEC}s, gộp câu sau vào cảnh này (không thì app nuốt ảnh cảnh sau vào clip)`);
      } else warnings.push(`${where}: clip chỉ dài ${r1(entry.shownSec)}s (gộp với cảnh sau sẽ quá ${CLIP_SCENE_PACE.max}s nên app để clip ngắn)`);
    }
    else if (entry.shownSec < rule.min) warnings.push(`${where}: ngắn hơn ${rule.min}s của đoạn ${rule.label}`);
    const max = scene.hold && !isClip && entry.startSec >= holdFromSec() ? HOLD_MAX_SEC : rule.max;
    if (entry.shownSec > max) {
      if (single) warnings.push(`${where}: một câu dài hơn ${max}s, không cắt giữa câu được; cân nhắc viết lại câu ngắn hơn`);
      else errors.push(`${where}: dài hơn ${max}s cho đoạn ${rule.label}${scene.hold ? ' (kể cả hold)' : ''}, tách thành 2–3 ảnh`);
    }
  });

  // Clip spacing under the schedule: thinning out after the all-clip first minute.
  if (clipScheduleMidSec !== null) {
    const mid = clipScheduleMidSec;
    const clipStarts = timed
      .map((entry, index) => ({ sec: entry.startSec, index }))
      .filter(({ index }) => scenes[index]?.clip === true);
    let last = clipStarts.filter(({ sec }) => sec < CLIP_SCHEDULE_INTRO_SEC).pop()?.sec ?? 0;
    for (const { sec, index } of clipStarts.filter(({ sec }) => sec >= CLIP_SCHEDULE_INTRO_SEC)) {
      const gap = sec - last;
      const where = `${at(index)} (${clock(sec)})`;
      if (sec < mid) {
        const rule = CLIP_GAPS.find(entry => sec < entry.untilSec)!;
        if (gap < rule.min) warnings.push(`${where}: clip cách clip trước ${r1(gap)}s, dày hơn nhịp ${rule.label}`);
      } else if (gap < 45) warnings.push(`${where}: nửa sau chỉ clip ở đầu chương, cách nhau ít nhất 45s (đang ${r1(gap)}s)`);
      last = sec;
    }
    // Stretches before the midpoint with no clip mark: the app then guesses clips from prompt words.
    const lastSec = partial ? (timed[timed.length - 1]?.startSec ?? 0) : mid;
    let prev = clipStarts.filter(({ sec }) => sec < CLIP_SCHEDULE_INTRO_SEC).pop()?.sec ?? CLIP_SCHEDULE_INTRO_SEC;
    for (const sec of [...clipStarts.map(({ sec }) => sec).filter(sec => sec >= CLIP_SCHEDULE_INTRO_SEC && sec < mid), Math.min(mid, lastSec)]) {
      const rule = CLIP_GAPS.find(entry => prev < entry.untilSec)!;
      if (sec - prev > rule.max) warnings.push(`${clock(prev)}–${clock(sec)}: ${r1(sec - prev)}s không có cảnh "clip", nhịp ${rule.label}`);
      prev = sec;
    }
  }

  // Adjacent pictures that are really the same picture.
  for (let i = 1; i < scenes.length; i += 1) {
    if (scenes[i]!.type === 'title' || scenes[i - 1]!.type === 'title') continue;
    const score = jaccard(words(scenePart(scenes[i - 1]!.prompt, flow)), words(scenePart(scenes[i]!.prompt, flow)));
    if (score >= SAME_PICTURE_JACCARD) warnings.push(`${at(i)}: gần giống hệt cảnh trước (${Math.round(score * 100)}% từ chung), đổi bố cục / góc / biểu tượng`);
  }

  return { passed: errors.length === 0, errors, warnings, scenes, stats: paceStats(timed) };
}

function planHash(scenes: AiVideoScenePrompt[]): string {
  let hash = 0;
  const text = JSON.stringify(scenes);
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) | 0;
  return (hash >>> 0).toString(16);
}

const post = (url: string) => serverRequest('POST', url);

// ---------- commands ----------
async function scan() {
  const refs = resolveScope(target);
  const rows = [];
  for (const ref of refs) {
    const file = readJson(path.join(ref.dir, AI_SCENE_PROMPTS_FILENAME));
    const scenes: any[] = file?.scenes ?? [];
    const state = readJson(path.join(ref.dir, STATE_FILE));
    // Done by this skill already: skipped unless asked (--force), like ctr_review.
    if (state?.status === 'drawn' && !has('force')) continue;
    const stats = paceStats(onScreen(scenes, audioSpeed(ref)));
    const missing = scenes.filter(scene => scene.type !== 'title' && !(scene.path && fs.existsSync(path.resolve(ref.dir, scene.path)))).length;
    rows.push({
      channel: ref.channel.name,
      channelId: ref.channel.id,
      videoId: ref.videoId,
      status: ref.status,
      title: ref.title,
      ...stats,
      missing,
      split: state?.status ?? (scenes.length ? 'app' : 'none'),
    });
  }
  rows.sort((a, b) => b.p90 - a.p90);
  if (has('json')) return console.log(JSON.stringify(rows, null, 2));
  console.log(`${rows.length} video (Prepared/Created). Cột: cảnh | trung vị s | p90 s | thân bài trung vị s | % cảnh >12s | dài nhất s | thiếu ảnh | trạng thái`);
  for (const row of rows) {
    console.log(
      [row.channel.slice(0, 14).padEnd(14), row.videoId.padEnd(11), row.status.padEnd(8), String(row.scenes).padStart(4), String(row.median).padStart(5), String(row.p90).padStart(5), String(row.bodyMedian).padStart(5), `${row.over12}%`.padStart(4), String(row.longest).padStart(5), String(row.missing).padStart(4), row.split.padEnd(8), row.title.slice(0, 40)].join(' | '),
    );
  }
}

/** Silence after a narration line (seconds on screen) long enough to be a beat or a chapter break. */
const BEAT_GAP_SEC = 1.6;

/**
 * The remake outline (remake/remake-*.json, newest) planned what is on screen per chapter: setting, who,
 * mood and the moment to hold. Written next to cues.txt so the scene plan follows the story's beats.
 */
function writeVisualBeats(videoDir: string, out: string): string | null {
  const remakeDir = path.join(videoDir, 'remake');
  const latest = fs.existsSync(remakeDir)
    ? fs.readdirSync(remakeDir).filter(name => /^remake-.*\.json$/.test(name)).sort().at(-1)
    : undefined;
  const outline = latest ? readJson(path.join(remakeDir, latest))?.outline : null;
  const target = path.join(out, 'beats.md');
  if (!outline?.chapters?.length) {
    if (fs.existsSync(target)) fs.unlinkSync(target);
    return null;
  }
  const chapters = (outline.chapters as Array<{ heading?: string; visual?: string }>).map(
    (chapter, index) => `## ${index + 1}. ${chapter.heading ?? ''}\n${chapter.visual?.trim() || '(dàn ý không ghi phân cảnh hình)'}`,
  );
  fs.writeFileSync(
    target,
    [
      `# Phân cảnh hình từ dàn ý remake (${latest})`,
      outline.hook ? `Hook 30 giây: ${outline.hook}` : '',
      outline.story ? `Nhân vật xuyên suốt: ${outline.story}` : '',
      '',
      ...chapters,
      '',
    ].join('\n'),
    'utf8',
  );
  return target;
}

async function info() {
  const ref = resolveVideo(target);
  const subtitle = subtitlePath(ref.dir);
  if (!subtitle) fail('Video chưa có transcript.srt / transcript-updated.srt.');
  const cues = await loadTranscriptCuesFromSrt(subtitle!);
  const speed = audioSpeed(ref);
  const flow = await resolveFlow(ref);
  const chapters = chapterStarts(ref.dir, cues);
  useClipSchedule(ref, srtTimestampToMs(cues.at(-1)!.endTime) / 1000 / speed);
  const out = workDir(ref);
  fs.mkdirSync(out, { recursive: true });

  const lines: string[] = [];
  cues.forEach((cue, index) => {
    const chapter = chapters.get(index);
    if (chapter) lines.push(`=== CHƯƠNG: ${chapter} ===`);
    const start = srtTimestampToMs(cue.startTime) / 1000 / speed;
    const length = (srtTimestampToMs(cue.endTime) - srtTimestampToMs(cue.startTime)) / 1000 / speed;
    // A long silence after a line is a beat the script asked for (（間）) or a chapter break: a natural cut or hold.
    const next = cues[index + 1];
    const gap = next ? (srtTimestampToMs(next.startTime) - srtTimestampToMs(cue.endTime)) / 1000 / speed : 0;
    lines.push(`#${index + 1} ${clock(start)} (${r1(length)}s) ${cue.text.replace(/\s+/g, ' ').trim()}${boundaryMark(cue)}${gap >= BEAT_GAP_SEC ? ` ⏸${r1(gap)}s` : ''}`);
  });
  fs.writeFileSync(path.join(out, 'cues.txt'), `${lines.join('\n')}\n`, 'utf8');
  const beatsFile = writeVisualBeats(ref.dir, out);

  const blockList = flow.blocks.map(block => `- \`{{${block.name}}}\`${block.required ? ' (bắt buộc ở mọi cảnh ảnh)' : ' (khi cảnh có nhân vật này)'} = "${block.text}"`).join('\n');
  const characterList = flow.characters
    .map(item => `- \`${item.id}\`: ${item.name ?? ''} ${item.description ? `— ${item.id === CHANNEL_MASCOT_CHARACTER_ID ? item.description : item.description.slice(0, 160)}` : ''}`)
    .join('\n');
  const plan = clusterVisualPlan(ref.channel.niche);
  const planText = plan
    ? [
        `\nKế hoạch hình của cụm ${plan.cluster}: hình chính là **${plan.lead === 'people' ? 'người (anime, có mặt thật)' : 'mascot'}**, mascot vai **${plan.mascotRole}**${plan.mascotRole === 'lead' ? '' : ` (tối đa ${Math.round(MASCOT_ROLE_MAX_SHARE[plan.mascotRole] * 100)}% cảnh)`}.`,
        `- Người: ${plan.people}`,
        `- Mascot: ${plan.mascot}`,
        `- Vì sao: ${plan.why}`,
        `- Cảnh mascot dẫn chuyện (CLI kiểm): ${
          plan.mascotRole === 'host'
            ? `chào / lời hứa trong ${NARRATOR_OPENING_SEC} giây đầu (LỖI nếu thiếu), mở mỗi chương (NHẮC), mở đoạn giải thích nghiên cứu bằng ẩn dụ, câu mời bình luận / đăng ký, cảnh kết (LỖI nếu thiếu); tổng 20–35% cảnh (NHẮC dưới ${Math.round(HOST_MIN_SHARE * 100)}%).`
            : plan.mascotRole === 'rare'
              ? `nếu có mascot thì chỉ cảnh chào trong ${NARRATOR_OPENING_SEC} giây đầu và cảnh kết.`
              : `mascot là nhân vật chính; câu chào trong ${NARRATOR_OPENING_SEC} giây đầu, câu mời bình luận / đăng ký và cảnh kết là mascot nhìn về người xem (NHẮC nếu thiếu).`
        }`,
      ].join('\n')
    : '';
  fs.writeFileSync(
    path.join(out, 'rules.md'),
    [
      `# Luật hình của kênh ${ref.channel.name}`,
      `Luồng: ${flow.mode} · prompt \`${flow.key}\` (bộ "${flow.setName}")`,
      planText,
      flow.blocks.length ? `\nKhối cố định (viết placeholder, CLI tự thay nguyên văn):\n${blockList}` : '\nKhông có khối cố định: tự viết đủ prompt theo luật dưới.',
      flow.forbidden.length ? `\nTừ cấm trong phần cảnh: ${flow.forbidden.join(', ')}` : '',
      characterList ? `\nNhân vật tham chiếu (mỗi cảnh ảnh phải có "references"):\n${characterList}` : '',
      '\nPhần thời lượng cảnh và định dạng JSON đầu ra trong prompt dưới KHÔNG áp dụng: theo luật nhịp của skill và định dạng plan.json.',
      '\n---\n',
      flow.rules,
    ].join('\n'),
    'utf8',
  );

  const current = readJson(path.join(ref.dir, AI_SCENE_PROMPTS_FILENAME))?.scenes ?? [];
  const totalSec = (srtTimestampToMs(cues.at(-1)!.endTime) / 1000) / speed;
  if (clipScheduleMidSec !== null) {
    console.log(
      `Kênh kiểu "Intro + clip xen kẽ": 0–1 phút mỗi cảnh 8–10 giây (mỗi cảnh một clip) · 1–3 phút 3–8 giây · 3 phút – ${clock(clipScheduleMidSec)} 4–12 giây · sau đó 5–15 giây`,
    );
  }
  const stats = paceStats(onScreen(current, speed));
  const state = readJson(path.join(ref.dir, STATE_FILE));
  console.log(`Video ${ref.videoId} · ${ref.channel.name} · ${ref.status} · "${ref.title}"`);
  console.log(`Thời lượng ${clock(totalSec)} · ${cues.length} câu (${cues.filter(endsSentence).length} câu kết thúc bằng ●) · tốc độ đọc x${speed.toFixed(3)} · transcript ${path.basename(subtitle!)} · ${chapters.size} chương nhận ra từ script.txt`);
  console.log(`Luồng hình: ${flow.mode} (${flow.key}) · ${flow.blocks.length} khối cố định · ${flow.forbidden.length} từ cấm${flow.characters.length ? ` · ${flow.characters.length} nhân vật` : ''}`);
  console.log(`Cảnh hiện tại: ${stats.scenes} · trung vị ${stats.median}s · p90 ${stats.p90}s · thân bài ${stats.bodyMedian}s · ${stats.over12}% >12s · dài nhất ${stats.longest}s`);
  const span = (from: number, to: number) => Math.max(0, Math.min(totalSec, to) - from);
  const estimate =
    clipScheduleMidSec !== null
      ? Math.round(span(0, 60) / 9 + span(60, 180) / 5.5 + span(180, clipScheduleMidSec) / 8 + span(clipScheduleMidSec, Infinity) / 10)
      : Math.round(span(0, 30) / 4 + span(30, 180) / 5.5 + span(180, 600) / 8 + span(600, Infinity) / 10);
  console.log(`Ước lượng theo luật nhịp: khoảng ${estimate} cảnh (±20%)`);
  if (state) console.log(`Skill đã chạy: ${state.status} lúc ${state.appliedAt}${state.drawnAt ? `, vẽ lúc ${state.drawnAt}` : ''}`);
  if (!PRODUCTION.has(ref.status)) console.log(`CHÚ Ý: trạng thái ${ref.status}, server chỉ vẽ ảnh cho video Prepared/Created.`);
  console.log(`Đã ghi: ${path.join(out, 'cues.txt')}`);
  console.log(`        ${path.join(out, 'rules.md')}`);
  if (beatsFile) console.log(`        ${beatsFile} (phân cảnh hình của dàn ý remake)`);
  console.log(`Viết kế hoạch vào: ${path.join(out, 'plan.json')}`);
}

async function check(partial = false): Promise<{ ref: VideoRef; result: CheckResult }> {
  const ref = resolveVideo(target);
  const subtitle = subtitlePath(ref.dir);
  if (!subtitle) fail('Video chưa có transcript.');
  const cues = await loadTranscriptCuesFromSrt(subtitle!);
  const flow = await resolveFlow(ref);
  const speed = audioSpeed(ref);
  useClipSchedule(ref, srtTimestampToMs(cues.at(-1)!.endTime) / 1000 / speed);
  const chapterCues = [...chapterStarts(ref.dir, cues).keys()];
  const result = checkPlan(loadPlan(ref, extra), cues, flow, speed, partial, chapterCues);
  if (partial) console.log(`(kiểm một phần: tới câu ${loadPlan(ref, extra).at(-1)?.to}/${cues.length}, cảnh cuối chưa tính độ dài)`);
  else writeJson(path.join(workDir(ref), 'check.json'), { checkedAt: new Date().toISOString(), passed: result.passed, errors: result.errors, warnings: result.warnings, stats: result.stats, hash: planHash(result.scenes) });
  const s = result.stats;
  console.log(`${result.passed ? 'ĐẠT' : 'CHƯA ĐẠT'} · ${s.scenes} cảnh · trung vị ${s.median}s · p90 ${s.p90}s · thân bài ${s.bodyMedian}s · ${s.over12}% >12s · dài nhất ${s.longest}s`);
  for (const error of result.errors.slice(0, 60)) console.log(`  LỖI  ${error}`);
  if (result.errors.length > 60) console.log(`  … thêm ${result.errors.length - 60} lỗi`);
  for (const warning of result.warnings.slice(0, 40)) console.log(`  NHẮC ${warning}`);
  if (result.warnings.length > 40) console.log(`  … thêm ${result.warnings.length - 40} nhắc`);
  return { ref, result };
}

async function apply() {
  const { ref, result } = await check();
  if (!result.passed) fail('Chưa ĐẠT: sửa kế hoạch rồi chạy lại.');
  const backup = path.join(ref.dir, BACKUP_DIR, stamp());
  let moved = 0;
  for (const name of SCENE_ARTIFACTS) {
    const from = path.join(ref.dir, name);
    if (!fs.existsSync(from)) continue;
    fs.mkdirSync(backup, { recursive: true });
    fs.renameSync(from, path.join(backup, name));
    moved += 1;
  }
  const previous = readJson(path.join(backup, AI_SCENE_PROMPTS_FILENAME))?.scenes ?? [];
  writeJson(path.join(ref.dir, AI_SCENE_PROMPTS_FILENAME), buildAiScenePromptsFile(ref.videoId, result.scenes));
  writeJson(path.join(ref.dir, 'scene-split-plan.json'), { scenes: loadPlan(ref, extra) });
  writeJson(path.join(ref.dir, STATE_FILE), {
    status: 'applied',
    appliedAt: new Date().toISOString(),
    hash: planHash(result.scenes),
    scenes: result.scenes.length,
    stats: result.stats,
    previous: { scenes: previous.length, stats: paceStats(onScreen(previous, audioSpeed(ref))) },
    backup: moved ? path.relative(ref.dir, backup) : null,
  });
  console.log(`Đã thay ${previous.length} cảnh cũ bằng ${result.scenes.length} cảnh mới.${moved ? ` Bản cũ (prompt, ảnh, clip) ở ${backup}` : ''}`);
  console.log('Ảnh chưa vẽ: chạy `npm run -s scene -- draw <video>` (server phải đang chạy).');
}

async function draw() {
  const ref = resolveVideo(target);
  const state = readJson(path.join(ref.dir, STATE_FILE));
  if (!state) fail('Video chưa áp kế hoạch của skill (chưa có scene-split.json). Chạy apply trước.');
  if (!PRODUCTION.has(ref.status)) fail(`Trạng thái ${ref.status}: server chỉ vẽ cho video Prepared/Created.`);
  if (!(await serverUp())) fail(`Server app không chạy ở cổng ${env.port}. Bật app rồi chạy lại.`);
  const busy = await serverBusy();
  if (busy > 0) console.log(`CHÚ Ý: hàng đợi app đang có ${busy} việc; vẽ ảnh sẽ tranh profile Flow với các việc đó.`);
  const before = readJson(path.join(ref.dir, AI_SCENE_PROMPTS_FILENAME))?.scenes ?? [];
  const missingBefore = before.filter((scene: any) => scene.type !== 'title' && !scene.path).length;
  console.log(`Gửi server vẽ ${missingBefore} ảnh còn thiếu (có thể mất lâu, đừng tắt app)…`);
  const started = Date.now();
  const response = await post(`/video-production/videos/${ref.channel.id}/${ref.videoId}/scenes/regenerate-missing`);
  const after = readJson(path.join(ref.dir, AI_SCENE_PROMPTS_FILENAME))?.scenes ?? [];
  const missing = after
    .map((scene: any, index: number) => ({ scene, index }))
    .filter(({ scene }: any) => scene.type !== 'title' && !(scene.path && fs.existsSync(path.resolve(ref.dir, scene.path))))
    .map(({ index }: any) => index + 1);
  const minutes = r1((Date.now() - started) / 60000);
  writeJson(path.join(ref.dir, STATE_FILE), { ...state, status: missing.length ? 'partial' : 'drawn', drawnAt: new Date().toISOString(), missing });
  if (response.status >= 400) console.log(`Server báo lỗi ${response.status}: ${typeof response.body === 'string' ? response.body.slice(0, 300) : JSON.stringify(response.body).slice(0, 300)}`);
  console.log(`Xong sau ${minutes} phút: ${after.length - missing.length}/${after.length} cảnh có ảnh.${missing.length ? ` Còn thiếu: ${missing.slice(0, 40).join(', ')}${missing.length > 40 ? '…' : ''} (chạy lại draw)` : ''}`);
}

async function restore() {
  const ref = resolveVideo(target);
  const root = path.join(ref.dir, BACKUP_DIR);
  const backups = fs.existsSync(root) ? fs.readdirSync(root).filter(name => !name.endsWith('-replaced')).sort() : [];
  const latest = backups.at(-1);
  if (!latest) fail('Không có bản sao lưu nào.');
  const aside = path.join(root, `${stamp()}-replaced`);
  for (const name of SCENE_ARTIFACTS) {
    const current = path.join(ref.dir, name);
    if (!fs.existsSync(current)) continue;
    fs.mkdirSync(aside, { recursive: true });
    fs.renameSync(current, path.join(aside, name));
  }
  for (const name of fs.readdirSync(path.join(root, latest!))) fs.renameSync(path.join(root, latest!, name), path.join(ref.dir, name));
  fs.rmSync(path.join(root, latest!), { recursive: true, force: true });
  const state = readJson(path.join(ref.dir, STATE_FILE)) ?? {};
  writeJson(path.join(ref.dir, STATE_FILE), { ...state, status: 'restored', restoredAt: new Date().toISOString() });
  console.log(`Đã trả lại bộ cảnh ${latest}. Bộ cảnh của skill để ở ${aside}.`);
}

const commands: Record<string, () => Promise<unknown>> = { scan, info, check: () => check(has('part')), apply, draw, restore };
const run = commands[command ?? ''];
if (!run) {
  console.log('Dùng: npm run -s scene -- scan [kênh|video] [--json] | info <video> | check <video> [plan.json] [--part] | apply <video> [plan.json] | draw <video> | restore <video>');
  process.exit(command ? 1 : 0);
}
run!()
  .then(() => process.exit(0))
  .catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
