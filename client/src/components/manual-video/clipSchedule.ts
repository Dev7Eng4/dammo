import type { ManualSceneItem } from '../../api/manualVideo'

/**
 * Mirrors the server's clip schedule (server/src/modules/video-production/shared/ai-video/ai-video-clip-schedule.ts)
 * so the "Intro + clip xen kẽ" preview shows the clips the server will make:
 * 0–1 min every moment is a clip; 1–3 min one every 20–30 s at emotional moments; 3 min – midpoint
 * one every 45–90 s, chapter starts first; second half only at chapter starts. Each clip fills 8–10 s,
 * taking the next scenes in when a scene is shorter.
 */
export const CLIP_SCHEDULE_INTRO_SEC = 60
export const CLIP_MIN_SEC = 8
export const CLIP_MAX_SEC = 10
const CLIP_WINDOW_TOLERANCE_SEC = 0.5
const DENSE_UNTIL_SEC = 180
/** A scene the scene LLM marked for a clip beats any unmarked one in the same window. */
const LLM_MARK_BONUS = 20
const LLM_MARK_GAP_MIN = 0.5
const LLM_MARK_GAP_MAX = 1.5

const EMOTION_RE =
  /\b(?:smil\w*|tears?|tearful|cry\w*|weep\w*|laugh\w*|surpris\w*|shock\w*|gasp\w*|realiz\w*|realis\w*|sigh\w*|relie\w*|hug\w*|embrac\w*|wav\w*|nod\w*|worr\w*|anxious|lonel\w*|sad\w*|joy\w*|delight\w*|startl\w*|blush\w*|frown\w*|tremb\w*|steam\w*|breez\w*|wind|falling|drifting|flickering|glow\w*)\b/i
const STILL_RE =
  /\b(?:text|caption|signboard|calendar|chart|graph|diagram|infographic|numbers|crowd|many people|group of|audience|close-up of (?:the |his |her |their )?hands?|fingers?)\b/i

export interface PlannedClip {
  index: number
  /** Scenes the clip covers, itself included. */
  span: number
}

export function toSec(srt: string): number {
  const match = /(\d+):(\d+):(\d+)[,.](\d+)/.exec(srt)
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 1000 : 0
}

/** Seconds on screen from scene `position` to the start of the scene after its span. */
export function clipWindowSec(scenes: ManualSceneItem[], position: number, span: number): number {
  const after = scenes[position + span]
  const end = after ? toSec(after.startTime) : toSec(scenes[scenes.length - 1]!.endTime)
  return Math.max(0, end - toSec(scenes[position]!.startTime))
}

/** Clips of the schedule, by position in `scenes` (scenes in video order). */
export function planScheduledClips(scenes: ManualSceneItem[]): PlannedClip[] {
  const count = scenes.length
  if (count === 0) return []
  const start = (i: number) => toSec(scenes[i]!.startTime)
  const isTitle = (i: number) => scenes[i]!.title !== undefined
  const eligible = (i: number) => scenes[i]!.hasImage && !isTitle(i)
  const anchored = (i: number) => Boolean(scenes[i]!.clip) || scenes[i]!.hasClip
  const midSec = Math.max(DENSE_UNTIL_SEC, toSec(scenes[count - 1]!.endTime) / 2)

  const chapterStarts = new Set<number>()
  for (let i = 0; i < count; i += 1) {
    if (!isTitle(i)) continue
    let next = i + 1
    while (next < count && isTitle(next)) next += 1
    if (next < count) chapterStarts.add(next)
  }

  const windowSec = (i: number, span: number) => clipWindowSec(scenes, i, span)
  const spanFor = (i: number, maxSpan: number) => {
    let span = 1
    while (
      span < maxSpan &&
      windowSec(i, span) < CLIP_MIN_SEC &&
      i + span < count &&
      eligible(i + span) &&
      !chapterStarts.has(i + span) &&
      !(anchored(i + span) && start(i + span) >= CLIP_SCHEDULE_INTRO_SEC) &&
      windowSec(i, span + 1) <= CLIP_MAX_SEC + CLIP_WINDOW_TOLERANCE_SEC
    ) {
      span += 1
    }
    return span
  }
  const fitCost = (i: number, span: number) => {
    const sec = windowSec(i, span)
    if (sec < CLIP_MIN_SEC) return CLIP_MIN_SEC - sec
    if (sec > CLIP_MAX_SEC + CLIP_WINDOW_TOLERANCE_SEC) return (sec - CLIP_MAX_SEC) * 3
    return 0
  }
  const momentScore = (prompt: string) => (EMOTION_RE.test(prompt) ? -2 : 0) + (STILL_RE.test(prompt) ? 4 : 0)

  const picked: PlannedClip[] = []
  let cursor = 0
  const take = (index: number, span: number) => {
    picked.push({ index, span })
    cursor = index + span
  }

  for (let i = 0; i < count && start(i) < CLIP_SCHEDULE_INTRO_SEC; ) {
    if (!eligible(i)) {
      i += 1
      continue
    }
    const span = spanFor(i, 4)
    take(i, span)
    i += span
  }

  const lastStart = () => (picked.length > 0 ? start(picked[picked.length - 1]!.index) : 0)
  const pickNext = (minGap: number, maxGap: number, limitSec: number, chapterBonus: number): PlannedClip | null => {
    const from = lastStart() + minGap
    const to = Math.min(lastStart() + maxGap, limitSec)
    // Same as the server: a scene the LLM marked counts in a wider window (it marks each band on its own).
    const markFrom = lastStart() + minGap * LLM_MARK_GAP_MIN
    const markTo = Math.min(lastStart() + maxGap * LLM_MARK_GAP_MAX, limitSec)
    // Same as the server: a clip already made is kept first, the schedule fills the gaps around it.
    for (let i = cursor; i < count && start(i) < Math.max(to, markTo); i += 1) {
      if (eligible(i) && scenes[i]!.hasClip && start(i) >= markFrom) return { index: i, span: spanFor(i, 3) }
    }
    let best: PlannedClip | null = null
    let bestScore = Infinity
    for (let i = cursor; i < count && start(i) < Math.max(to, markTo); i += 1) {
      if (!eligible(i)) continue
      const marked = anchored(i)
      if (marked ? start(i) < markFrom : start(i) < from || start(i) >= to) continue
      const span = spanFor(i, 3)
      const score =
        fitCost(i, span) +
        momentScore(scenes[i]!.prompt ?? '') -
        (chapterStarts.has(i) ? chapterBonus : 0) -
        (scenes[i]!.clip ? LLM_MARK_BONUS : 0)
      if (score < bestScore) {
        best = { index: i, span }
        bestScore = score
      }
    }
    if (best) return best
    for (let i = cursor; i < count && start(i) < limitSec; i += 1) {
      if (eligible(i) && start(i) >= from) return { index: i, span: spanFor(i, 3) }
    }
    return null
  }

  for (let next = pickNext(20, 30, DENSE_UNTIL_SEC, 0); next; next = pickNext(20, 30, DENSE_UNTIL_SEC, 0)) take(next.index, next.span)
  for (let next = pickNext(45, 90, midSec, 6); next; next = pickNext(45, 90, midSec, 6)) take(next.index, next.span)
  for (let i = cursor; i < count; i += 1) {
    if (i < cursor || start(i) < midSec || !eligible(i)) continue
    if (chapterStarts.has(i) ? start(i) < lastStart() + 20 : !anchored(i) || start(i) < lastStart() + 45) continue
    take(i, spanFor(i, 3))
  }
  return picked
}
