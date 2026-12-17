/**
 * Manga-style vertical captions (縦書き) burned in through ASS.
 *
 * - Narration: a square white box with a black border, columns read right to left.
 * - Dialogue (a cue that is a 「…」 line of a character): an oval speech bubble, no tail.
 *
 * Each sits in a corner of the frame. By default narration is top-right and bubbles top-left; a
 * per-scene plan (manga-caption-plan.json, written by the jp-psy-manga skill after looking at the
 * images) moves them off faces and key details.
 *
 * Columns use the font's own vertical glyphs: the font is named with an `@` prefix, which makes
 * libass pick the vertical forms (、。 in the top-right of their cell, upright ー and 「」, small
 * kana in place) and lay glyphs out sideways; each column is then turned 90° to run downwards.
 * A run of one or two half-width digits stays upright, side by side in one cell (縦中横).
 */
import type { CaptionCue } from './caption-segment.js';
import { splitCaptionSentence } from './caption-segment.js';
import type { CaptionStylePreset } from './caption-styles.js';
import { CANVAS_H, CANVAS_W } from './canvas.constants.js';

/** Longest caption (characters) once the track is re-cut; it fills about three columns. */
export const MANGA_MAX_CUE_CHARS = 27;

const NARRATION_EM = 60;
const BUBBLE_EM = 56;
const NARRATION_MAX_COLUMN = 9;
const BUBBLE_MAX_COLUMN = 7;
/** Distance from the frame edge to the box or bubble (px). */
const EDGE_MARGIN = 28;
const BORDER_PX = 4;
/** Centre-to-centre distance in em: down a column, and between columns. */
const GLYPH_PITCH = 0.9;
const COLUMN_PITCH = 1.2;
/** Letter spacing that pulls glyphs from the font's 1 em advance to GLYPH_PITCH (libass scales it with \\fscx). */
const RUN_SPACING = `\\fsp${Math.round((GLYPH_PITCH - 1) * NARRATION_EM * 10) / 10}`;
const BOX_PADDING = 0.55;
/** Upright digit cells (縦中横): one or two half-width digits. */
const DIGIT_CELL = /^[0-9]{1,2}$/;

export const MANGA_ANCHORS = ['top-right', 'top-left', 'bottom-right', 'bottom-left'] as const;
export type MangaAnchor = (typeof MANGA_ANCHORS)[number];
export const DEFAULT_NARRATION_ANCHOR: MangaAnchor = 'top-right';
export const DEFAULT_BUBBLE_ANCHOR: MangaAnchor = 'top-left';

/** Where captions go while one scene is on screen (times on the final video's timeline). */
export interface MangaPlacement {
  startMs: number;
  endMs: number;
  narration?: MangaAnchor;
  bubble?: MangaAnchor;
}

export function isMangaAnchor(value: unknown): value is MangaAnchor {
  return typeof value === 'string' && (MANGA_ANCHORS as readonly string[]).includes(value);
}

/** The placement of the scene that is on screen longest while the cue shows. */
export function placementForCue(placements: MangaPlacement[] | undefined, cue: CaptionCue): MangaPlacement | undefined {
  let best: MangaPlacement | undefined;
  let bestOverlap = 0;
  for (const placement of placements ?? []) {
    const overlap = Math.min(cue.endMs, placement.endMs) - Math.max(cue.startMs, placement.startMs);
    if (overlap > bestOverlap) {
      best = placement;
      bestOverlap = overlap;
    }
  }
  return best;
}

const OPEN_QUOTE = new Set(['「', '『']);
const CLOSE_QUOTE = new Set(['」', '』']);
/** Share of a cue's characters that must be a character's spoken line for it to get a bubble. */
const DIALOGUE_SHARE = 0.6;

/**
 * Marks which cues are dialogue. A spoken line starts a cue with 「 and runs, across cues, until
 * the matching 」. A quote inside a narration sentence (和夫さんは「いや」と笑って) stays narration.
 */
export function classifyDialogueCues(cues: CaptionCue[]): boolean[] {
  let depth = 0;
  /** The open quote began at the start of a cue, so it is a spoken line. */
  let spokenOpen = false;

  return cues.map(cue => {
    const chars = Array.from(cue.text.replace(/\s+/g, ''));
    let inside = 0;
    for (const [i, ch] of chars.entries()) {
      if (OPEN_QUOTE.has(ch)) {
        if (depth === 0) spokenOpen = i === 0;
        depth++;
      }
      if (depth > 0 && spokenOpen) inside++;
      if (CLOSE_QUOTE.has(ch) && depth > 0) {
        depth--;
        if (depth === 0) spokenOpen = false;
      }
    }
    // Trailing 。 or ！ after the closing bracket still belongs to the line.
    return chars.length > 0 && inside / chars.length >= DIALOGUE_SHARE;
  });
}

/** One glyph cell of a column: a character, or a run of 1–2 half-width digits set side by side. */
function columnCells(column: string): string[] {
  const cells: string[] = [];
  const chars = Array.from(column);
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (/[0-9]/.test(ch) && /[0-9]/.test(chars[i + 1] ?? '') && !/[0-9]/.test(chars[i + 2] ?? '') && !/[0-9]/.test(chars[i - 1] ?? '')) {
      cells.push(ch + chars[++i]);
      continue;
    }
    cells.push(ch);
  }
  return cells;
}

function escapeGlyph(ch: string): string {
  return ch.replace(/\\/g, '＼').replace(/\{/g, '｛').replace(/\}/g, '｝');
}

function fmt(n: number): string {
  return String(Math.round(n * 10) / 10);
}

/** Size tags for glyphs drawn at `em` (styles are sized for NARRATION_EM). */
function scaleTags(em: number, extraX = 1): string {
  const scale = Math.round((em / NARRATION_EM) * 100);
  const x = Math.round(scale * extraX);
  return scale === 100 && x === 100 ? '' : `\\fscx${x}\\fscy${scale}`;
}

/**
 * One column whose first cell's centre-top is (x, top): runs of text as one vertical-font event each,
 * digit cells as upright events of their own.
 */
function columnEventsAt(start: string, end: string, cells: string[], x: number, top: number, em: number): string {
  let out = '';
  let run = '';
  let runFrom = 0;
  const flush = (upTo: number) => {
    if (!run) return;
    // \an4 + \frz-90: the sideways line's left-middle becomes the column's top-centre.
    out += `Dialogue: 2,${start},${end},MangaGlyph,,0,0,0,,{\\an4\\frz-90\\pos(${fmt(x)},${fmt(top + runFrom * GLYPH_PITCH * em)})${scaleTags(em)}${RUN_SPACING}}${escapeGlyph(run)}\n`;
    run = '';
    runFrom = upTo;
  };
  for (const [i, cell] of cells.entries()) {
    if (DIGIT_CELL.test(cell)) {
      flush(i);
      const y = top + (i + 0.5) * GLYPH_PITCH * em;
      out += `Dialogue: 2,${start},${end},MangaDigit,,0,0,0,,{\\an5\\pos(${fmt(x)},${fmt(y)})${scaleTags(em, cell.length === 2 ? 0.6 : 1)}}${cell}\n`;
      runFrom = i + 1;
      continue;
    }
    if (!run) runFrom = i;
    run += cell;
  }
  flush(cells.length);
  return out;
}

interface ColumnBlock {
  columns: string[][];
  /** Text block size in px (glyph cells only, no padding). */
  width: number;
  height: number;
}

function layoutColumns(text: string, maxColumn: number, em: number): ColumnBlock {
  const clean = text.replace(/\s+/g, '');
  const columns = splitCaptionSentence(clean, maxColumn).map(columnCells);
  const longest = Math.max(1, ...columns.map(c => c.length));
  return {
    columns,
    width: em + (columns.length - 1) * COLUMN_PITCH * em,
    height: em + (longest - 1) * GLYPH_PITCH * em,
  };
}

/** Events for columns whose block's top-right corner is (right, top). */
function columnEvents(start: string, end: string, block: ColumnBlock, right: number, top: number, em: number): string {
  return block.columns
    .map((column, ci) => columnEventsAt(start, end, column, right - em / 2 - ci * COLUMN_PITCH * em, top, em))
    .join('');
}

function narrationEvents(start: string, end: string, text: string, anchor: MangaAnchor): string {
  const em = NARRATION_EM;
  const block = layoutColumns(text, NARRATION_MAX_COLUMN, em);
  const pad = BOX_PADDING * em;
  const w = Math.round(block.width + pad * 2);
  const h = Math.round(block.height + pad * 2);
  const x0 = anchor.endsWith('right') ? CANVAS_W - EDGE_MARGIN - w : EDGE_MARGIN;
  const y0 = anchor.startsWith('top') ? EDGE_MARGIN : CANVAS_H - EDGE_MARGIN - h;
  const box = `m ${x0} ${y0} l ${x0 + w} ${y0} ${x0 + w} ${y0 + h} ${x0} ${y0 + h}`;
  return (
    `Dialogue: 0,${start},${end},MangaShape,,0,0,0,,{\\an7\\pos(0,0)\\p1}${box}{\\p0}\n` +
    columnEvents(start, end, block, x0 + w - pad, y0 + pad, em)
  );
}

/** Closed oval path centred at (cx, cy) with radii (a, b), as four Bézier quarters. */
function ovalPath(cx: number, cy: number, a: number, b: number): string {
  const k = 0.5523;
  const p = (x: number, y: number) => `${fmt(x)} ${fmt(y)}`;
  return (
    `m ${p(cx + a, cy)} ` +
    `b ${p(cx + a, cy + b * k)} ${p(cx + a * k, cy + b)} ${p(cx, cy + b)} ` +
    `b ${p(cx - a * k, cy + b)} ${p(cx - a, cy + b * k)} ${p(cx - a, cy)} ` +
    `b ${p(cx - a, cy - b * k)} ${p(cx - a * k, cy - b)} ${p(cx, cy - b)} ` +
    `b ${p(cx + a * k, cy - b)} ${p(cx + a, cy - b * k)} ${p(cx + a, cy)}`
  );
}

function bubbleEvents(start: string, end: string, text: string, anchor: MangaAnchor): string {
  const em = BUBBLE_EM;
  const block = layoutColumns(text, BUBBLE_MAX_COLUMN, em);
  const halfW = block.width / 2;
  const halfH = block.height / 2;
  // Oval wide enough for the text block's corners: pick a, then the b that puts the corners inside.
  const a = halfW + em * 0.75;
  const b = halfH / Math.sqrt(1 - (halfW * halfW) / (a * a)) + em * 0.2;
  // A very tall bubble never pushes its centre past the middle of the frame.
  const cx = anchor.endsWith('left') ? EDGE_MARGIN + a : CANVAS_W - EDGE_MARGIN - a;
  const cy = anchor.startsWith('top')
    ? Math.min(EDGE_MARGIN + b, CANVAS_H / 2)
    : Math.max(CANVAS_H - EDGE_MARGIN - b, CANVAS_H / 2);

  return (
    `Dialogue: 0,${start},${end},MangaShape,,0,0,0,,{\\an7\\pos(0,0)\\p1}${ovalPath(cx, cy, a, b)}{\\p0}\n` +
    columnEvents(start, end, block, cx + halfW, cy - halfH, em)
  );
}

export function buildMangaAssStyles(fontName: string, preset: CaptionStylePreset): string {
  const ratio = preset.fontLineHeightRatio ?? 1;
  // ASS font size is the line height; glyphs are drawn at fontSize / ratio. Bubbles scale per event.
  const fontSize = Math.round(NARRATION_EM * ratio);
  const ink = preset.primaryColor;
  const glyph = (name: string, font: string) =>
    `Style: ${name},${font},${fontSize},${ink},${ink},&H00FFFFFF,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1\r\n`;
  return (
    `Style: MangaShape,${fontName},20,&H00FFFFFF,&H00FFFFFF,&H00101010,&H00000000,0,0,0,0,100,100,0,0,1,${BORDER_PX},0,7,0,0,0,1\r\n` +
    glyph('MangaGlyph', `@${fontName}`) +
    glyph('MangaDigit', fontName)
  );
}

/** ASS events for one cue: a narration box or, for a spoken line, a speech bubble. */
export function buildMangaCueEvents(
  start: string,
  end: string,
  text: string,
  isDialogue: boolean,
  placement?: Pick<MangaPlacement, 'narration' | 'bubble'>,
): string {
  return isDialogue
    ? bubbleEvents(start, end, text, placement?.bubble ?? DEFAULT_BUBBLE_ANCHOR)
    : narrationEvents(start, end, text, placement?.narration ?? DEFAULT_NARRATION_ANCHOR);
}
