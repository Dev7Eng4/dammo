/**
 * Manga caption skill (jp-psy-manga): Claude looks at every scene image with its captions drawn on, and
 * picks the corner of the frame for the narration box and the speech bubble so they cover no face, no
 * speaker and no key detail. This CLI gives it the material, renders previews, checks the plan and writes
 * it to the video (manga-caption-plan.json). The app reads the plan the next time the video is assembled
 * with the `manga_vertical` caption style.
 *
 *   npm run -s manga -- scan [channel|video]
 *   npm run -s manga -- info <video>
 *   npm run -s manga -- preview <video> [scene…] [--plan <plan.json>] [--default] [--out <dir>]
 *   npm run -s manga -- check <video> [plan.json]
 *   npm run -s manga -- apply <video> [plan.json]
 *   npm run -s manga -- clear <video>
 *
 * Not imported by main.ts: editing it never restarts the server.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../config/paths.js';
import { resolveFfmpegLocation } from '../infrastructure/ffmpeg/ffmpeg-location.js';
import { srtTimestampToMs } from '../infrastructure/subtitle/srt-utils.js';
import {
  MANGA_CAPTION_PLAN_FILENAME,
  type MangaPlanScene,
  readMangaPlan,
} from '../modules/video-production/shared/ai-video/ai-video-manga-plan.js';
import { AI_SCENE_PROMPTS_FILENAME } from '../modules/video-production/shared/ai-video/ai-video.constants.js';
import type { AiVideoScenePrompt } from '../modules/video-production/shared/ai-video/ai-video.types.js';
import { type CaptionCue, resegmentJapaneseCues } from '../modules/video-production/shared/render-core/caption-segment.js';
import { getCaptionStylePreset } from '../modules/video-production/shared/render-core/caption-styles.js';
import {
  buildMangaAssStyles,
  buildMangaCueEvents,
  classifyDialogueCues,
  DEFAULT_BUBBLE_ANCHOR,
  DEFAULT_NARRATION_ANCHOR,
  isMangaAnchor,
  MANGA_ANCHORS,
  MANGA_MAX_CUE_CHARS,
  type MangaAnchor,
} from '../modules/video-production/shared/render-core/manga-caption.js';
import { escapePathForFfmpegSubtitles, parseSrtCues } from '../modules/video-production/shared/render-core/subtitle.js';
import { clock, fail, readJson, resolveScope, resolveVideo, stamp, subtitlePath, type VideoRef, writeJson } from './lib/production-video.js';

const WORK_ROOT = path.join(paths.dataDir, 'manga-skill');
const BACKUP_DIR = 'manga-backup';
const FONT_DIR = path.join(paths.dataDir, 'assets', 'fonts');
const LABEL_FONT = 'NotoSansJP-Black.ttf';
const MANGA_STYLE = 'manga_vertical';
/** Preview cells: 3 columns of half-size frames, 6 per sheet. */
const CELL_W = 640;
const CELL_H = 390;
const PER_SHEET = 6;

const argv = process.argv.slice(2);
const has = (name: string) => argv.includes(`--${name}`);
const flag = (name: string) => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};
const FLAGS_WITH_VALUE = new Set(['--out', '--plan']);
// A video id may start with one "-", so only "--" marks a flag.
const positional = argv.filter((arg, index) => !arg.startsWith('--') && !FLAGS_WITH_VALUE.has(argv[index - 1] ?? ''));
const [command, target, ...rest] = positional;
const slashes = (p: string) => p.replaceAll('\\', '/');
const ffmpegExe = () => path.join(resolveFfmpegLocation(), process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');

// ---------- video ----------
interface Cue extends CaptionCue {
  dialogue: boolean;
}

interface SceneRow {
  n: number;
  startMs: number;
  endMs: number;
  isTitle: boolean;
  image: string | null;
  cues: Cue[];
  prompt: string;
}

interface Video {
  ref: VideoRef;
  rows: SceneRow[];
  cues: Cue[];
  usesManga: boolean;
}

function existing(dir: string, relative: string | undefined): string | null {
  if (!relative?.trim()) return null;
  const file = path.isAbsolute(relative) ? relative : path.resolve(dir, relative);
  return fs.existsSync(file) ? file : null;
}

/** The same cues the app burns in: re-cut Japanese track, each marked narration or dialogue. */
function mangaCues(dir: string): Cue[] {
  const srt = subtitlePath(dir);
  if (!srt) return [];
  const cues = resegmentJapaneseCues(parseSrtCues(fs.readFileSync(srt, 'utf8')), MANGA_MAX_CUE_CHARS);
  const dialogue = classifyDialogueCues(cues);
  return cues.map((cue, i) => ({ ...cue, dialogue: dialogue[i]! }));
}

function loadVideo(ref: VideoRef): Video {
  const data = readJson(path.join(ref.dir, AI_SCENE_PROMPTS_FILENAME));
  const scenes: AiVideoScenePrompt[] = Array.isArray(data?.scenes) ? data.scenes : [];
  const cues = mangaCues(ref.dir);
  const rows = scenes.map((scene, index): SceneRow => {
    const startMs = srtTimestampToMs(scene.startTime);
    const next = scenes[index + 1];
    const endMs = next ? srtTimestampToMs(next.startTime) : srtTimestampToMs(scene.endTime);
    const isTitle = scene.type === 'title';
    return {
      n: index + 1,
      startMs,
      endMs,
      isTitle,
      image: isTitle ? null : existing(ref.dir, scene.path),
      // A cue belongs to the scene it overlaps most, as the app matches it.
      cues: [],
      prompt: String(scene.prompt ?? '').replace(/\s+/g, ' ').slice(0, 240),
    };
  });
  for (const cue of cues) {
    let best: SceneRow | undefined;
    let bestOverlap = 0;
    for (const row of rows) {
      const overlap = Math.min(cue.endMs, row.endMs) - Math.max(cue.startMs, row.startMs);
      if (overlap > bestOverlap) {
        best = row;
        bestOverlap = overlap;
      }
    }
    best?.cues.push(cue);
  }
  return { ref, rows, cues, usesManga: ref.channel.captionStyleKey === MANGA_STYLE };
}

const workDir = (ref: VideoRef) => path.join(WORK_ROOT, ref.channel.id, ref.videoId);
const defaultPlanFile = (ref: VideoRef) => path.join(workDir(ref), 'plan.json');

function loadPlanFile(file: string): MangaPlanScene[] {
  if (!fs.existsSync(file)) return fail(`Không thấy plan: ${file}`);
  const data = readJson(file);
  if (!Array.isArray(data?.scenes)) return fail(`Plan phải có dạng { "scenes": [...] }: ${file}`);
  return data.scenes;
}

/** Corners per scene: the given plan, else the one already on the video, else the defaults. */
function cornersFor(video: Video, plan: MangaPlanScene[] | null): Map<number, { narration: MangaAnchor; bubble: MangaAnchor }> {
  const entries = plan ?? readMangaPlan(video.ref.dir);
  const byScene = new Map(entries.map(entry => [Number(entry.scene), entry]));
  return new Map(
    video.rows.map(row => {
      const entry = byScene.get(row.n);
      return [
        row.n,
        {
          narration: isMangaAnchor(entry?.narration) ? entry.narration : DEFAULT_NARRATION_ANCHOR,
          bubble: isMangaAnchor(entry?.bubble) ? entry.bubble : DEFAULT_BUBBLE_ANCHOR,
        },
      ];
    }),
  );
}

const longest = (cues: Cue[]) => cues.reduce<Cue | undefined>((a, b) => (!a || b.text.length > a.text.length ? b : a), undefined);

// ---------- commands ----------
function scan() {
  const refs = resolveScope(target).filter(ref => fs.existsSync(path.join(ref.dir, AI_SCENE_PROMPTS_FILENAME)));
  if (!refs.length) return console.log('Không có video nào có danh sách cảnh.');
  console.log('video | kênh | style | cảnh | thoại | plan');
  for (const ref of refs) {
    const video = loadVideo(ref);
    const hasPlan = fs.existsSync(path.join(ref.dir, MANGA_CAPTION_PLAN_FILENAME));
    const dialogue = video.cues.filter(cue => cue.dialogue).length;
    console.log(
      `${ref.videoId} | ${ref.channel.name ?? ref.channel.id} | ${video.usesManga ? 'manga' : ref.channel.captionStyleKey ?? 'default'} | ` +
        `${video.rows.length} | ${dialogue}/${video.cues.length} | ${hasPlan ? 'có' : '-'} | ${ref.status}`,
    );
  }
}

function info() {
  const ref = resolveVideo(target);
  const video = loadVideo(ref);
  const corners = cornersFor(video, null);
  const lines: string[] = [
    `Video ${ref.videoId} · ${ref.title}`,
    `Kênh ${ref.channel.name ?? ref.channel.id} · caption style: ${ref.channel.captionStyleKey ?? 'default'}${video.usesManga ? '' : '  ⚠ kênh chưa dùng manga_vertical'}`,
    `${video.rows.length} cảnh · ${video.cues.length} caption (${video.cues.filter(c => c.dialogue).length} thoại 💬)`,
    `Plan trên video: ${fs.existsSync(path.join(ref.dir, MANGA_CAPTION_PLAN_FILENAME)) ? 'có' : 'chưa (đang dùng góc mặc định: lời kể top-right, thoại top-left)'}`,
    '',
    'Dòng caption: ▢ lời kể (khung vuông), 💬 thoại (bong bóng). Góc hiện tại: N=lời kể, B=bong bóng.',
    '',
  ];
  for (const row of video.rows) {
    const c = corners.get(row.n)!;
    const kinds = new Set(row.cues.map(cue => (cue.dialogue ? '💬' : '▢')));
    lines.push(
      `#${row.n} ${clock(row.startMs / 1000)}–${clock(row.endMs / 1000)}${row.isTitle ? ' TIÊU ĐỀ (không caption)' : ''}` +
        `${!row.isTitle && !row.image ? ' ⚠ THIẾU ẢNH' : ''} · ${[...kinds].join('') || 'không caption'} · N=${c.narration} B=${c.bubble}`,
    );
    if (row.prompt) lines.push(`  ảnh: ${row.prompt}`);
    for (const cue of row.cues) lines.push(`  ${cue.dialogue ? '💬' : '▢'} ${cue.text}`);
  }
  const out = path.join(workDir(ref), 'scenes.txt');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, lines.join('\n') + '\n', 'utf8');
  console.log(lines.slice(0, 6).join('\n'));
  console.log(`Đã ghi ${slashes(out)}`);
}

/** One preview frame: the scene image with its longest narration and longest dialogue drawn at their corners. */
function renderPreview(row: SceneRow, corners: { narration: MangaAnchor; bubble: MangaAnchor }, out: string, assFile: string) {
  const preset = getCaptionStylePreset(MANGA_STYLE);
  const narration = longest(row.cues.filter(cue => !cue.dialogue));
  const bubble = longest(row.cues.filter(cue => cue.dialogue));
  let events = '';
  if (narration) events += buildMangaCueEvents('0:00:00.00', '0:00:05.00', narration.text, false, corners);
  if (bubble) events += buildMangaCueEvents('0:00:00.00', '0:00:05.00', bubble.text, true, corners);
  const ass =
    `[Script Info]\r\nScriptType: v4.00+\r\nPlayResX: 1280\r\nPlayResY: 720\r\n\r\n[V4+ Styles]\r\n` +
    `Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\r\n` +
    `${buildMangaAssStyles(preset.fontAssName, preset)}\r\n[Events]\r\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\r\n${events}`;
  fs.writeFileSync(assFile, ass, 'utf8');
  const label = `#${row.n}  N=${corners.narration}${bubble ? `  B=${corners.bubble}` : ''}`;
  const filter =
    `scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,` +
    `subtitles='${escapePathForFfmpegSubtitles(assFile)}':fontsdir=.,` +
    `drawtext=fontfile=${LABEL_FONT}:text='${label}':fontsize=30:fontcolor=yellow:box=1:boxcolor=black@0.7:boxborderw=6:x=(w-tw)/2:y=h-th-10`;
  execFileSync(ffmpegExe(), ['-v', 'error', '-y', '-i', row.image!, '-vf', filter, '-frames:v', '1', out], {
    cwd: FONT_DIR,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}

function tile(files: string[], out: string) {
  const args = ['-v', 'error', '-y'];
  for (const file of files) args.push('-i', file);
  const cells = files.map((_, i) => `[${i}:v]scale=${CELL_W}:${CELL_H - 30}:force_original_aspect_ratio=decrease,pad=${CELL_W}:${CELL_H}:(ow-iw)/2:(oh-ih)/2:black,setsar=1[c${i}]`);
  const cols = Math.min(3, files.length);
  const layout = files.map((_, i) => `${(i % cols) * CELL_W}_${Math.floor(i / cols) * CELL_H}`).join('|');
  const merge = files.length === 1 ? '[c0]null[v]' : `${files.map((_, i) => `[c${i}]`).join('')}xstack=inputs=${files.length}:layout=${layout}:fill=black[v]`;
  args.push('-filter_complex', `${cells.join(';')};${merge}`, '-map', '[v]', '-frames:v', '1', '-q:v', '3', out);
  execFileSync(ffmpegExe(), args, { stdio: ['ignore', 'ignore', 'inherit'] });
}

function preview() {
  const ref = resolveVideo(target);
  const video = loadVideo(ref);
  const planFile = flag('plan');
  const plan = has('default') ? [] : planFile ? loadPlanFile(planFile) : fs.existsSync(defaultPlanFile(ref)) ? loadPlanFile(defaultPlanFile(ref)) : null;
  const corners = cornersFor(video, plan);
  const wanted = rest.map(Number).filter(n => Number.isInteger(n) && n > 0);
  const rows = video.rows.filter(row => row.image && row.cues.length && (!wanted.length || wanted.includes(row.n)));
  if (!rows.length) return fail('Không có cảnh nào có ảnh và caption để xem.');

  const out = flag('out') ?? path.join(workDir(ref), 'preview');
  const frames = path.join(out, 'frames');
  fs.mkdirSync(frames, { recursive: true });
  const sheets: string[] = [];
  for (let start = 0; start < rows.length; start += PER_SHEET) {
    const group = rows.slice(start, start + PER_SHEET);
    const files = group.map(row => {
      const file = path.join(frames, `scene-${String(row.n).padStart(3, '0')}.jpg`);
      renderPreview(row, corners.get(row.n)!, file, path.join(frames, `scene-${row.n}.ass`));
      return file;
    });
    const sheet = path.join(out, `sheet-${String(sheets.length + 1).padStart(2, '0')}_${group[0]!.n}-${group.at(-1)!.n}.jpg`);
    tile(files, sheet);
    sheets.push(sheet);
  }
  console.log(`${rows.length} cảnh, ${sheets.length} bảng (${plan === null ? 'góc trên video / mặc định' : has('default') ? 'góc mặc định' : 'theo plan'}):`);
  for (const sheet of sheets) console.log(`  ${slashes(sheet)}`);
}

interface CheckResult {
  ok: boolean;
  plan: MangaPlanScene[];
}

function check(): CheckResult & { ref: VideoRef } {
  const ref = resolveVideo(target);
  const video = loadVideo(ref);
  const plan = loadPlanFile(rest[0] ?? defaultPlanFile(ref));
  const errors: string[] = [];
  const notes: string[] = [];
  const seen = new Set<number>();
  for (const entry of plan) {
    const n = Number(entry.scene);
    const row = video.rows[n - 1];
    if (!Number.isInteger(n) || !row) {
      errors.push(`scene ${entry.scene}: không có cảnh này (1–${video.rows.length})`);
      continue;
    }
    if (seen.has(n)) errors.push(`#${n}: lặp lại`);
    seen.add(n);
    for (const key of ['narration', 'bubble'] as const) {
      if (entry[key] !== undefined && !isMangaAnchor(entry[key])) errors.push(`#${n} ${key}: "${entry[key]}" không hợp lệ (${MANGA_ANCHORS.join(', ')})`);
    }
    if (entry.bubble && !row.cues.some(cue => cue.dialogue)) notes.push(`#${n}: có bubble nhưng cảnh không có thoại (không sao, chỉ thừa)`);
    if (!entry.why?.trim()) notes.push(`#${n}: thiếu why`);
  }
  const unplanned = video.rows.filter(row => row.image && row.cues.length && !seen.has(row.n)).map(row => row.n);
  if (unplanned.length) notes.push(`${unplanned.length} cảnh có caption chưa có trong plan (dùng góc mặc định): ${unplanned.slice(0, 30).join(', ')}${unplanned.length > 30 ? '…' : ''}`);
  if (!video.usesManga) notes.push(`kênh đang dùng caption style "${ref.channel.captionStyleKey ?? 'default'}", plan chỉ có tác dụng khi kênh chọn manga_vertical`);

  for (const line of errors) console.log(`LỖI  ${line}`);
  for (const line of notes) console.log(`NHẮC ${line}`);
  const ok = errors.length === 0;
  console.log(ok ? `ĐẠT: ${plan.length} cảnh trong plan.` : `CHƯA ĐẠT: ${errors.length} lỗi.`);
  return { ok, plan, ref };
}

function apply() {
  const { ok, plan, ref } = check();
  if (!ok) process.exit(1);
  const file = path.join(ref.dir, MANGA_CAPTION_PLAN_FILENAME);
  if (fs.existsSync(file)) {
    const backup = path.join(ref.dir, BACKUP_DIR, `${stamp()}-${MANGA_CAPTION_PLAN_FILENAME}`);
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    fs.copyFileSync(file, backup);
    console.log(`Sao lưu plan cũ: ${slashes(backup)}`);
  }
  writeJson(file, { updatedAt: new Date().toISOString(), scenes: plan.map(({ scene, narration, bubble, why }) => ({ scene, narration, bubble, why })) });
  console.log(`Đã ghi ${slashes(file)}. Có hiệu lực lần ghép video tới.`);
}

function clear() {
  const ref = resolveVideo(target);
  const file = path.join(ref.dir, MANGA_CAPTION_PLAN_FILENAME);
  if (!fs.existsSync(file)) return console.log('Video chưa có plan.');
  const backup = path.join(ref.dir, BACKUP_DIR, `${stamp()}-${MANGA_CAPTION_PLAN_FILENAME}`);
  fs.mkdirSync(path.dirname(backup), { recursive: true });
  fs.renameSync(file, backup);
  console.log(`Đã bỏ plan (sao lưu ${slashes(backup)}). Video quay về góc mặc định.`);
}

switch (command) {
  case 'scan':
    scan();
    break;
  case 'info':
    info();
    break;
  case 'preview':
    preview();
    break;
  case 'check':
    if (!check().ok) process.exit(1);
    break;
  case 'apply':
    apply();
    break;
  case 'clear':
    clear();
    break;
  default:
    console.log('Lệnh: scan | info | preview | check | apply | clear');
}
