import { srtTimestampToMs } from '../../../../infrastructure/subtitle/srt-utils.js';
import { isTitleScene } from './ai-video-title-card.js';
import type { AiVideoScenePrompt, TranscriptCue } from './ai-video.types.js';

/**
 * Clip schedule of the `ai_interleaved_video` type ("Intro + clip xen kẽ"): dense at the hook, thinning
 * out as the viewer settles in.
 *
 * | Part              | Image scenes | Clips                                             |
 * |-------------------|--------------|---------------------------------------------------|
 * | 0 – 1 min         | 8–10 s       | every moment is a clip                            |
 * | 1 – 3 min         | 3–8 s        | about one every 20–30 s, at emotional moments      |
 * | 3 min – midpoint  | 4–12 s       | one every 45–90 s, chapter starts first           |
 * | second half       | 5–15 s       | only at chapter starts                            |
 *
 * Clips are made 8–10 s long (Flow/Veo animates that length well): a shorter scene takes the next
 * scenes into its clip (`clipSpan`) until the clip fills 8–10 s.
 */
export const CLIP_SCHEDULE_INTRO_SEC = 60;
export const CLIP_SCHEDULE_MIN_CLIP_SEC = 8;
export const CLIP_SCHEDULE_MAX_CLIP_SEC = 10;
/** A clip window may run this far past the clip max (the last fraction of a second holds). */
const CLIP_WINDOW_TOLERANCE_SEC = 0.5;
/** Second band ends here; the third runs to the midpoint (never before this). */
const CLIP_SCHEDULE_DENSE_UNTIL_SEC = 180;

/** How a band picks its clips: every scene, every 20–30 s, every 45–90 s, chapter starts only. */
export type ClipBandKind = 'intro' | 'dense' | 'sparse' | 'chapters';

export interface ClipScheduleBand {
  kind: ClipBandKind;
  fromSec: number;
  toSec: number;
  /** Longest image scene the scene split may cut in this band. */
  maxSceneSec: number;
  label: string;
}

/** Midpoint of the video, never before 3 min (short videos have no "3 min → midpoint" band). */
export function clipScheduleMidSec(totalSec: number): number {
  return Math.max(CLIP_SCHEDULE_DENSE_UNTIL_SEC, totalSec / 2);
}

/** Scene-length bands of the schedule, in video order. */
export function clipScheduleBands(totalSec: number): ClipScheduleBand[] {
  const mid = clipScheduleMidSec(totalSec);
  const bands: ClipScheduleBand[] = [
    { kind: 'intro', fromSec: 0, toSec: CLIP_SCHEDULE_INTRO_SEC, maxSceneSec: CLIP_SCHEDULE_MAX_CLIP_SEC, label: 'clip 0–1 min' },
    { kind: 'dense', fromSec: CLIP_SCHEDULE_INTRO_SEC, toSec: CLIP_SCHEDULE_DENSE_UNTIL_SEC, maxSceneSec: 8, label: '1–3 min' },
    { kind: 'sparse', fromSec: CLIP_SCHEDULE_DENSE_UNTIL_SEC, toSec: mid, maxSceneSec: 12, label: '3 min – midpoint' },
    { kind: 'chapters', fromSec: mid, toSec: Infinity, maxSceneSec: 15, label: 'second half' },
  ];
  return bands.filter(band => band.toSec > band.fromSec);
}

const CLIP_PICK_RULE: Record<ClipBandKind, string> = {
  intro:
    'Đây là 1 phút đầu video: MỌI cảnh ảnh trong đoạn này đều là clip (đều có "clip": true và "motionPrompt"). Mỗi cảnh dài 8–10 giây: gộp 2–3 câu cùng một khoảnh khắc thành một cảnh, không dài quá 10 giây, cắt ở cuối câu.',
  dense:
    'Đây là phút 1–3: chọn khoảng 1 cảnh mỗi 20–30 giây, đúng khoảnh khắc có cảm xúc hoặc hành động khớp lời đọc (nhận ra, ngạc nhiên, nhẹ nhõm, rơi nước mắt, mỉm cười, thở dài, ôm, vẫy tay) hoặc vật chuyển động tự nhiên (hơi nước, lá rơi, rèm bay, nắng, mưa trên cửa sổ).',
  sparse:
    'Đây là đoạn từ phút 3 tới giữa video: chọn khoảng 1 cảnh mỗi 45–90 giây, ưu tiên câu mở một chương hay một mục mới (第N位, その1, 二つ目, ここからは…) và cao trào cảm xúc của câu chuyện.',
  chapters:
    'Đây là nửa sau video: CHỈ chọn cảnh mở một chương hay một mục mới (câu chuyển sang ý lớn mới), các cảnh chọn cách nhau ít nhất 45 giây. Đoạn không có chương hay mục mới thì không chọn cảnh nào.',
};

/**
 * Text appended to the scene template (any channel's: plain, mascot or reference) for a chunk under
 * the clip schedule: the LLM marks the clip scenes itself (`clip`, `motionPrompt`) and draws them to move.
 */
export function clipMarkInstructions(kind: ClipBandKind): string {
  return `

## CLIP CHUYỂN ĐỘNG (bổ sung cho đoạn transcript này)
Một số cảnh của video được biến thành clip chuyển động 8–10 giây bằng Veo, dùng ảnh của cảnh làm khung hình đầu. Bạn chọn cảnh làm clip ngay bây giờ, vì bạn đang đọc lời thoại.

Chọn cảnh: ${CLIP_PICK_RULE[kind]}

Với mỗi cảnh chọn làm clip, thêm 2 trường vào object của cảnh đó (giữ nguyên mọi trường khác và đúng định dạng JSON đã yêu cầu):
- "clip": true
- "motionPrompt": một câu tiếng Anh 15–60 từ, viết cho chính ảnh của cảnh: chủ thể + 1 cử động chính khớp đúng cảm xúc của câu đang đọc + 1 chi tiết nền lay động nhẹ. Cử động nhỏ và chậm (slowly, gently, softly). Không nhắc máy quay (zoom, pan, camera), không chữ, không thêm người hay vật mới, không đổi cảnh, không mô tả lại cả bức ảnh. Ví dụ: "the old woman slowly lowers the letter and smiles through tears, the curtain beside her sways gently in the breeze".
Cảnh không làm clip: KHÔNG thêm hai trường này.

Cảnh clip được dài 8–10 giây kể cả khi giới hạn thời lượng ở trên thấp hơn (gộp các câu cùng một khoảnh khắc), không bao giờ quá 10 giây.
Ảnh của cảnh clip phải vẽ để chuyển động được: một chủ thể chính (tối đa 2 người), có khoảng trống quanh nhân vật, trung cảnh hoặc toàn thân, nhân vật không bị cắt ở mép khung; KHÔNG chữ, số, lịch, biểu đồ, biển hiệu, sách mở; KHÔNG đông người; KHÔNG cận cảnh bàn tay hay ngón tay.`;
}

/** Cues of each band (by cue start), in order; empty bands are left out. */
export function splitCuesByClipSchedule(
  cues: TranscriptCue[],
  totalSec: number,
): Array<{ band: ClipScheduleBand; cues: TranscriptCue[] }> {
  return clipScheduleBands(totalSec)
    .map(band => ({
      band,
      cues: cues.filter(cue => {
        const startSec = srtTimestampToMs(cue.startTime) / 1_000;
        return startSec >= band.fromSec && startSec < band.toSec;
      }),
    }))
    .filter(entry => entry.cues.length > 0);
}

export interface PlannedClip {
  /** Scene whose image becomes the clip. */
  index: number;
  /** Scenes the clip covers, itself included. */
  span: number;
}

/** Prompt words of a moment worth moving: a feeling or a small action. */
const EMOTION_RE =
  /\b(?:smil\w*|tears?|tearful|cry\w*|weep\w*|laugh\w*|surpris\w*|shock\w*|gasp\w*|realiz\w*|realis\w*|sigh\w*|relie\w*|hug\w*|embrac\w*|wav\w*|nod\w*|worr\w*|anxious|lonel\w*|sad\w*|joy\w*|delight\w*|startl\w*|blush\w*|frown\w*|tremb\w*|steam\w*|breez\w*|wind|falling|drifting|flickering|glow\w*)\b/i;
/** Pictures Veo moves badly: text, charts, crowds, hands. */
const STILL_RE =
  /\b(?:text|caption|signboard|calendar|chart|graph|diagram|infographic|numbers|crowd|many people|group of|audience|close-up of (?:the |his |her |their )?hands?|fingers?)\b/i;

/** A scene the scene LLM marked as a clip (`clip: true`) beats any unmarked one in the same window. */
const LLM_MARK_BONUS = 20;
/** A marked scene may start from this share of the band's shortest gap after the last clip… */
const LLM_MARK_GAP_MIN = 0.5;
/** …up to this multiple of its longest gap. */
const LLM_MARK_GAP_MAX = 1.5;

function momentScore(prompt: string): number {
  return (EMOTION_RE.test(prompt) ? -2 : 0) + (STILL_RE.test(prompt) ? 4 : 0);
}

/**
 * Which scenes become clips under the schedule, and how many scenes each clip covers. Only scenes with
 * an image count; title cards never get a clip and are never covered. A clip never covers the start
 * of a chapter (the scene after a title card) or a scene the LLM marked for its own clip from before it.
 * Scenes the scene LLM marked (`clip: true`, it read the narration) win inside each window; without
 * marks the prompt's words decide.
 */
export function planScheduledClips(scenes: AiVideoScenePrompt[], audioSpeed = 1): PlannedClip[] {
  const count = scenes.length;
  if (count === 0) return [];
  const speed = audioSpeed > 0 ? audioSpeed : 1;
  const startSec = (index: number) => srtTimestampToMs(scenes[index]!.startTime) / 1_000;
  const endSec = (index: number) => srtTimestampToMs(scenes[index]!.endTime) / 1_000;
  const eligible = (index: number) => Boolean(scenes[index]?.path?.trim()) && !isTitleScene(scenes[index]!);
  const hasClip = (index: number) => Boolean(scenes[index]?.videoPath);
  /** Marked by the scene LLM, or its clip already made: a fixed point of the schedule. */
  const anchored = (index: number) => Boolean(scenes[index]?.clip) || hasClip(index);
  const totalSec = endSec(count - 1);
  const midSec = clipScheduleMidSec(totalSec);

  const chapterStarts = new Set<number>();
  scenes.forEach((scene, index) => {
    if (!isTitleScene(scene)) return;
    let next = index + 1;
    while (next < count && isTitleScene(scenes[next]!)) next += 1;
    if (next < count) chapterStarts.add(next);
  });

  /** Seconds on screen from scene `index` to the start of the scene after its span. */
  const windowSec = (index: number, span: number) => {
    const after = index + span;
    const end = after < count ? startSec(after) : endSec(count - 1);
    return Math.max(0, end - startSec(index)) / speed;
  };
  const spanFor = (index: number, maxSpan: number) => {
    let span = 1;
    while (
      span < maxSpan &&
      windowSec(index, span) < CLIP_SCHEDULE_MIN_CLIP_SEC &&
      index + span < count &&
      eligible(index + span) &&
      !chapterStarts.has(index + span) &&
      // Outside the intro (where every scene is marked) a marked scene keeps its own clip.
      !(anchored(index + span) && startSec(index + span) >= CLIP_SCHEDULE_INTRO_SEC) &&
      windowSec(index, span + 1) <= CLIP_SCHEDULE_MAX_CLIP_SEC + CLIP_WINDOW_TOLERANCE_SEC
    ) {
      span += 1;
    }
    return span;
  };
  const fitCost = (index: number, span: number) => {
    const sec = windowSec(index, span);
    if (sec < CLIP_SCHEDULE_MIN_CLIP_SEC) return CLIP_SCHEDULE_MIN_CLIP_SEC - sec;
    if (sec > CLIP_SCHEDULE_MAX_CLIP_SEC + CLIP_WINDOW_TOLERANCE_SEC) return (sec - CLIP_SCHEDULE_MAX_CLIP_SEC) * 3;
    return 0;
  };

  const picked: PlannedClip[] = [];
  /** First scene a new clip may start at (after the last clip's span). */
  let cursor = 0;
  const take = (index: number, span: number) => {
    picked.push({ index, span });
    cursor = index + span;
  };

  // 0 – 1 min: back-to-back clips over every scene.
  for (let index = 0; index < count && startSec(index) < CLIP_SCHEDULE_INTRO_SEC; ) {
    if (!eligible(index)) {
      index += 1;
      continue;
    }
    const span = spanFor(index, 4);
    take(index, span);
    index += span;
  }

  const lastStart = () => (picked.length > 0 ? startSec(picked[picked.length - 1]!.index) : 0);
  /**
   * Best clip starting `minGap`–`maxGap` after the last clip and before `limitSec`; when no scene
   * starts inside the window (long scenes), the first one after it.
   */
  const pickNext = (minGap: number, maxGap: number, limitSec: number, chapterBonus: number): PlannedClip | null => {
    const from = lastStart() + minGap;
    const to = Math.min(lastStart() + maxGap, limitSec);
    // The LLM marks each band on its own (it cannot see the last clip of the band before), so a marked
    // scene counts in a wider window: otherwise one mark a little early skips it and every later mark.
    const markFrom = lastStart() + minGap * LLM_MARK_GAP_MIN;
    const markTo = Math.min(lastStart() + maxGap * LLM_MARK_GAP_MAX, limitSec);
    // A clip already made (under an earlier plan or by hand) is kept first: the schedule fills the gaps
    // around existing clips instead of asking for new ones right next to them.
    for (let index = cursor; index < count && startSec(index) < Math.max(to, markTo); index += 1) {
      if (eligible(index) && hasClip(index) && startSec(index) >= markFrom) return { index, span: spanFor(index, 3) };
    }
    let best: PlannedClip | null = null;
    let bestScore = Infinity;
    for (let index = cursor; index < count && startSec(index) < Math.max(to, markTo); index += 1) {
      if (!eligible(index)) continue;
      const marked = anchored(index);
      if (marked ? startSec(index) < markFrom : startSec(index) < from || startSec(index) >= to) continue;
      const span = spanFor(index, 3);
      const score =
        fitCost(index, span) +
        momentScore(scenes[index]!.prompt ?? '') -
        (chapterStarts.has(index) ? chapterBonus : 0) -
        (scenes[index]!.clip ? LLM_MARK_BONUS : 0);
      if (score < bestScore) {
        best = { index, span };
        bestScore = score;
      }
    }
    if (best) return best;
    for (let index = cursor; index < count && startSec(index) < limitSec; index += 1) {
      if (eligible(index) && startSec(index) >= from) return { index, span: spanFor(index, 3) };
    }
    return null;
  };

  // 1 – 3 min: about one clip every 20–30 s, preferring emotional moments.
  for (let next = pickNext(20, 30, CLIP_SCHEDULE_DENSE_UNTIL_SEC, 0); next; next = pickNext(20, 30, CLIP_SCHEDULE_DENSE_UNTIL_SEC, 0)) {
    take(next.index, next.span);
  }
  // 3 min – midpoint: one clip every 45–90 s, chapter starts first.
  for (let next = pickNext(45, 90, midSec, 6); next; next = pickNext(45, 90, midSec, 6)) {
    take(next.index, next.span);
  }
  // Second half: only where a chapter starts (a title card before it, or the LLM marked the scene).
  for (let index = cursor; index < count; index += 1) {
    if (index < cursor || startSec(index) < midSec || !eligible(index)) continue;
    if (chapterStarts.has(index) ? startSec(index) < lastStart() + 20 : !anchored(index) || startSec(index) < lastStart() + 45) continue;
    take(index, spanFor(index, 3));
  }
  return picked;
}

/**
 * Scenes with the planned spans written as `clipSpan` (the clip's length and the assembly follow it).
 * A span already on a scene (chosen by hand or by the jp-psy-motion skill) is kept.
 */
export function withPlannedClipSpans(scenes: AiVideoScenePrompt[], plan: PlannedClip[]): AiVideoScenePrompt[] {
  const spans = new Map(plan.map(clip => [clip.index, clip.span]));
  return scenes.map((scene, index) => {
    const span = spans.get(index);
    if (!span || span <= 1 || (Number.isInteger(scene.clipSpan) && scene.clipSpan! > 1)) return scene;
    return { ...scene, clipSpan: span };
  });
}
