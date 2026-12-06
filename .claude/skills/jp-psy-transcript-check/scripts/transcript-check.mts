/**
 * Machine side of the jp-psy-transcript-check skill: READ-ONLY check of a Japanese SRT for speech-recognition
 * (ASR) errors - the same thing the app's "Cập nhật transcript (LLM)" step looks for
 * (server/src/modules/video-production/shared/assets/transcript-updater.ts) - but it only reports, never edits.
 * Same input format as the app ([index] text, 80 per batch). Claude reads the batches and lists findings;
 * `report` checks every finding against the real SRT (index exists, the wrong text is really on that line)
 * so nothing invented reaches the user.
 *
 * Run from server/ :
 *   CHECK=../.claude/skills/jp-psy-transcript-check/scripts/transcript-check.mts
 *   node_modules/.bin/tsx $CHECK scan   [<channel id|dir>]
 *   node_modules/.bin/tsx $CHECK prep   <target> --out <dir> [--batch 80] [--max-min 0]
 *   node_modules/.bin/tsx $CHECK report <target> --out <dir>
 * <target> = video id (channel video or media-downloads/youtube/<id>), video folder, or a .srt/.vtt file.
 * Nothing is ever written to the video folder: all files go to --out.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../../..');
const serverSrc = path.join(repoRoot, 'server/src');
const dataDir = path.join(repoRoot, 'server/data');
const channelsDir = path.join(dataDir, 'youtube-channels');
const mediaDir = path.join(dataDir, 'media-downloads/youtube');
const load = (rel: string) => import(pathToFileURL(path.join(serverSrc, rel)).href);

/** Order the app reads subtitles in (transcript-updated.srt wins), then the raw download before the LLM step. */
const CANDIDATES = ['transcript-updated.srt', 'transcript.srt', 'transcript.ja.srt', 'transcript.ja.vtt'];
const FINDINGS = 'findings.json';
/** A line break inside one cue, kept through the one-line-per-cue format. */
const NL = '⏎';
const LEVELS = ['high', 'medium', 'low'] as const;

const argv = process.argv.slice(2);
const flag = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? undefined : argv[i + 1];
};
const VALUE_FLAGS = ['--out', '--batch', '--max-min'];
const positional = argv.filter((arg, i) => !arg.startsWith('--') && !VALUE_FLAGS.includes(argv[i - 1] ?? ''));
const [command, target] = positional;

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};
const readJson = (file: string): any => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
};
const slashes = (p: string) => p.replaceAll('\\', '/');
const rel = (p: string) => slashes(path.relative(repoRoot, p));
const pad = (n: number) => String(n).padStart(2, '0');
const toLine = (text: string) => text.replace(/\r/g, '').replace(/\n/g, NL);
const flat = (text: string) => text.replace(/\s+/g, '');
/** 00:01:27,280 → 1:27 */
const clock = (ts: string) => ts.replace(/,\d+$/, '').replace(/^00:/, '').replace(/^0(\d:)/, '$1');

// ---------- locate ----------
function findDir(input: string): string {
  if (/[\\/]/.test(input) && fs.existsSync(input)) return path.resolve(input);
  if (fs.existsSync(channelsDir)) {
    for (const channel of fs.readdirSync(channelsDir)) {
      const dir = path.join(channelsDir, channel, 'videos', input);
      if (fs.existsSync(dir)) return dir;
    }
  }
  const media = path.join(mediaDir, input);
  if (fs.existsSync(media)) return media;
  return fail(`Không thấy video: ${input}`);
}

function locate(input: string | undefined): { dir: string; file: string } {
  if (!input) return fail('Thiếu video (id, thư mục hoặc file .srt/.vtt).');
  const resolved = /[\\/]|\.(srt|vtt)$/i.test(input) && fs.existsSync(input) ? path.resolve(input) : findDir(input);
  if (fs.statSync(resolved).isFile()) return { dir: path.dirname(resolved), file: resolved };
  const name = CANDIDATES.find(n => fs.existsSync(path.join(resolved, n)));
  if (!name) return fail(`Thư mục không có transcript (${CANDIDATES.join(', ')}): ${rel(resolved)}`);
  return { dir: resolved, file: path.join(resolved, name) };
}

/** Parsed cues of the target. A .vtt is cleaned with the app's cleanSrt on a copy inside `out`, never in place. */
async function loadBlocks(file: string, out: string): Promise<any[]> {
  const { parseSrt } = await load('infrastructure/subtitle/srt-utils.ts');
  let srt = file;
  if (/\.vtt$/i.test(file)) {
    const copy = path.join(out, 'source.vtt');
    fs.copyFileSync(file, copy);
    const { cleanSrt } = await load('infrastructure/subtitle/clean-srt.ts');
    srt = await cleanSrt(copy);
  }
  const blocks = parseSrt(fs.readFileSync(srt, 'utf8'));
  if (!blocks.length) fail(`SRT rỗng hoặc sai định dạng: ${rel(file)}`);
  return blocks;
}

// ---------- commands ----------
async function scan() {
  const { youtubeChannelsRepository } = await load('modules/youtube-channels/youtube-channels.repository.ts');
  const channels: any[] = youtubeChannelsRepository.findAll();
  const wanted = target ? path.basename(path.resolve(target)) : undefined;
  if (wanted && !channels.some(c => c.id === wanted)) fail(`Không thấy kênh: ${wanted}`);
  const rows: string[] = [];
  for (const channel of channels) {
    if (wanted && channel.id !== wanted) continue;
    if (channel.language !== 'ja' || !String(channel.type).startsWith('reup_audio')) continue;
    const videosDir = path.join(channelsDir, channel.id, 'videos');
    if (!fs.existsSync(videosDir)) continue;
    for (const id of fs.readdirSync(videosDir)) {
      const name = CANDIDATES.find(n => fs.existsSync(path.join(videosDir, id, n)));
      if (!name) continue;
      const cues = (fs.readFileSync(path.join(videosDir, id, name), 'utf8').match(/-->/g) ?? []).length;
      rows.push(`${id} | ${cues} dòng | ${name} | ${(channel.name ?? '').slice(0, 24)}`);
    }
  }
  console.log(rows.length ? rows.join('\n') : 'Không có video nào (kênh reup_audio tiếng Nhật có transcript).');
  console.log(`\n${rows.length} video. Chỉ liệt kê kênh reup_audio tiếng Nhật: kênh khác có transcript sinh từ kịch bản, không có lỗi nghe.`);
}

async function prep() {
  const out = flag('out') ?? fail('Thiếu --out <dir>.');
  const { file, dir } = locate(target);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const blocks = await loadBlocks(file, out);
  const { chunkSrtBlocks, splitSrtBlocksByMaxDuration } = await load('infrastructure/subtitle/srt-utils.ts');
  const maxMin = Number(flag('max-min') ?? 0);
  const { head } = maxMin > 0 ? splitSrtBlocksByMaxDuration(blocks, maxMin * 60_000) : { head: blocks };
  const batches: any[][] = chunkSrtBlocks(head, Number(flag('batch') ?? 80));

  batches.forEach((batch, i) => {
    const text = batch.map(b => `[${b.index}] ${toLine(b.text)}`).join('\n') + '\n';
    fs.writeFileSync(path.join(out, `batch-${pad(i + 1)}.txt`), text, 'utf8');
  });
  fs.writeFileSync(
    path.join(out, 'manifest.json'),
    JSON.stringify({ dir, source: file, batches: batches.map((b, i) => ({ file: `batch-${pad(i + 1)}.txt`, from: b[0].index, to: b.at(-1).index })), checkedBlocks: head.length, totalBlocks: blocks.length }, null, 2),
  );
  const meta = readJson(path.join(dir, 'video-meta.json'));
  console.log(`Video: ${rel(dir)}${meta?.source_title ? `\nTiêu đề gốc: ${meta.source_title}` : ''}`);
  console.log(`Nguồn: ${path.basename(file)}${/\.vtt$/i.test(file) ? ' (làm sạch trên bản sao)' : ''}`);
  console.log(`${head.length}/${blocks.length} dòng → ${batches.length} lô trong ${slashes(out)}`);
  if (head.length < blocks.length) console.log(`Không kiểm ${blocks.length - head.length} dòng sau phút ${maxMin}.`);
  console.log(`Đọc từng batch-NN.txt, ghi các lỗi tìm được vào ${slashes(path.join(out, FINDINGS))}, rồi chạy report.`);
}

interface Finding {
  index: number;
  wrong: string;
  right: string;
  reason?: string;
  confidence?: (typeof LEVELS)[number];
}

async function report() {
  const out = flag('out') ?? fail('Thiếu --out <dir>.');
  const manifest = readJson(path.join(out, 'manifest.json')) ?? fail(`Chưa prep: thiếu ${slashes(out)}/manifest.json`);
  const { file, dir } = locate(target);
  if (path.resolve(file) !== path.resolve(manifest.source)) fail(`Thư mục ${slashes(out)} được prep cho ${rel(manifest.source)}, không phải ${rel(file)}.`);
  const raw = readJson(path.join(out, FINDINGS));
  if (!Array.isArray(raw)) fail(`Thiếu hoặc sai ${FINDINGS}: cần mảng [{ index, wrong, right, reason, confidence }] (mảng rỗng nếu không có lỗi).`);
  const blocks = await loadBlocks(file, out);
  const byIndex = new Map(blocks.map(b => [b.index, b]));
  const checkedTo = manifest.batches.at(-1)?.to ?? 0;

  const valid: (Finding & { start: string; text: string })[] = [];
  const rejected: string[] = [];
  const seen = new Set<string>();
  for (const f of raw as Finding[]) {
    const block = byIndex.get(Number(f.index));
    const wrong = String(f.wrong ?? '');
    const right = String(f.right ?? '');
    if (!block) {
      rejected.push(`[${f.index}] không có dòng này`);
      continue;
    }
    // The wrong text may run across the cue break into the next line (ASR cuts mid-word).
    const next = byIndex.get(block.index + 1);
    if (!wrong || !(flat(block.text).includes(flat(wrong)) || (next && flat(block.text + next.text).includes(flat(wrong))))) {
      rejected.push(`[${f.index}] "${wrong}" không có trong dòng: ${toLine(block.text)}`);
      continue;
    }
    if (!right || flat(right) === flat(wrong)) {
      rejected.push(`[${f.index}] "${wrong}" thiếu chữ đúng`);
      continue;
    }
    const key = `${block.index}|${flat(wrong)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const confidence = LEVELS.includes(f.confidence as any) ? f.confidence : 'medium';
    valid.push({ ...f, index: block.index, wrong, right, confidence, start: block.start, text: block.text });
  }
  valid.sort((a, b) => a.index - b.index);

  const count = (level: string) => valid.filter(f => f.confidence === level).length;
  const meta = readJson(path.join(dir, 'video-meta.json'));
  const lines = [
    `# Kiểm tra lỗi nghe: ${path.basename(dir)}`,
    meta?.source_title ? `\n${meta.source_title}` : '',
    `\nFile: \`${rel(file)}\` — kiểm ${manifest.checkedBlocks}/${manifest.totalBlocks} dòng (tới [${checkedTo}]).`,
    `\n**${valid.length} lỗi nghi ngờ** (chắc: ${count('high')}, khá chắc: ${count('medium')}, nghi: ${count('low')}) trên ${new Set(valid.map(f => f.index)).size} dòng.`,
    '',
    '| Dòng | Giờ | Sai → Đúng | Độ chắc | Lý do | Câu gốc |',
    '|---|---|---|---|---|---|',
    ...valid.map(
      f =>
        `| [${f.index}] | ${clock(f.start)} | ${f.wrong} → **${f.right}** | ${{ high: 'chắc', medium: 'khá chắc', low: 'nghi' }[f.confidence!]} | ${(f.reason ?? '').replace(/\|/g, '/')} | ${toLine(f.text).replace(/\|/g, '/')} |`,
    ),
  ];
  if (rejected.length) lines.push(`\nBỏ ${rejected.length} mục không khớp transcript:`, ...rejected.map(r => `- ${r}`));
  const md = lines.filter(l => l !== '').join('\n').replace(/\n(?=\| Dòng)/, '\n\n') + '\n';
  fs.writeFileSync(path.join(out, 'report.md'), md, 'utf8');
  console.log(md);
  console.log(`Báo cáo: ${slashes(path.join(out, 'report.md'))}. Không ghi gì vào thư mục video.`);
}

switch (command) {
  case 'scan':
    await scan();
    break;
  case 'prep':
    await prep();
    break;
  case 'report':
    await report();
    break;
  default:
    fail('Lệnh: scan | prep | report (xem đầu file).');
}
