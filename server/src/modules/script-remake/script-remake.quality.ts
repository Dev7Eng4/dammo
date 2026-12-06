/**
 * Mechanical checks on one remade chapter, run in code right after the LLM writes it. They catch the
 * faults that make a remake read as generic or broken when narrated: template transitions, the same
 * mood words over and over, a sentence or example phrase written twice, placeholders the TTS reads
 * aloud, Latin letters, and a chapter far off its length. A failing chapter is sent back once.
 */

/** Phrases that mark the "recap, then announce the next chapter" mould. */
const TEMPLATE_PHRASES = ['それではここから', '次の章では', '先ほどお話ししたように', 'ここまでお話ししてきた'];

/** Mood words that turn a script vague when repeated; limit per chapter. */
const MOOD_WORDS: { label: string; pattern: RegExp; max: number }[] = [
  { label: '温かい', pattern: /温か|あたたか/g, max: 1 },
  { label: '心地よい', pattern: /心地よ|心地良/g, max: 1 },
  { label: '安心感', pattern: /安心感/g, max: 1 },
  { label: 'キャッチボール', pattern: /キャッチボール/g, max: 1 },
  { label: 'ほんの', pattern: /ほんの/g, max: 2 },
];

const SOFT_ENDINGS = /(ですよ|のですね)[。！!]/g;
const MAX_SOFT_ENDINGS = 2;
const PLACEHOLDER = /[〇○◯]{2}|××|ＸＸ|△△/;
const LATIN = /[A-Za-zＡ-Ｚａ-ｚ]/;
/** A chapter may open with "…ありませんか" this many times in the whole video. */
const MAX_QUESTION_OPENINGS = 2;
const QUESTION_OPENING = /(ことは|経験は)?ありませんか[。？?]?$/;
/**
 * Characters in a row (punctuation removed) that count as a repeated passage: against earlier
 * chapters, and tighter inside one chapter, where an example phrase written twice is the usual fault.
 */
const REPEAT_WINDOW = 18;
const REPEAT_WINDOW_SAME_CHAPTER = 12;
/**
 * Characters in a row (punctuation removed) shared with the reference transcript that count as copied
 * wording. Same size as the 15-gram similarity gate, so a chapter that passes here keeps that gate low.
 */
const SOURCE_COPY_WINDOW = 15;
/** At most this many copied sentences are quoted back to the LLM. */
const SOURCE_COPY_QUOTES = 5;
const LENGTH_MIN_RATIO = 0.75;
const LENGTH_MAX_RATIO = 1.35;

/**
 * A line holding only （間） marks a beat: the narration holds a longer silence there (a turn in the
 * story, a line that should land). It is not spoken and has no caption.
 */
export const BEAT_MARK = '（間）';
const BEAT_LINE = /^[（(]\s*間\s*[）)]$/;
export function isBeatMark(sentence: string): boolean {
  return BEAT_LINE.test(sentence.trim());
}
/** Beats per chapter: more and the pauses stop meaning anything. */
const MAX_BEATS_PER_CHAPTER = 3;

/** About 30 seconds of narration at ~300 characters a minute. */
export const HOOK_CHARS = 160;
/**
 * Openers that make the first 30 seconds sound like an AI or a TV announcer: greetings, announcing the
 * topic instead of showing it, hedged appeals to "many people", stock proverbs about ageing.
 */
const HOOK_CLICHES: { label: string; pattern: RegExp }[] = [
  { label: '挨拶', pattern: /^(こんにちは|こんばんは|はじめまして|皆さん|みなさん|皆様)/ },
  { label: '今回は／この動画では', pattern: /(今回は|この動画では|本日は|今日の動画)/ },
  { label: '〜についてお話し／ご紹介／解説します', pattern: /(について|を)(詳しく)?(お話し|お伝え|ご紹介|紹介|解説)(して)?(いき)?(ます|しましょう|したいと思います)/ },
  { label: '〜という方も多いのではないでしょうか', pattern: /(方|人)(も|は)(多い|少なくない)の(では|じゃ)ないでしょうか/ },
  { label: '誰しも一度は', pattern: /誰(しも|でも)一度は/ },
  { label: '〜と言われています', pattern: /と言われています/ },
  { label: 'ぜひ最後まで', pattern: /(ぜひ|是非)最後まで/ },
  { label: '年を重ねると〜ものです', pattern: /(年を|年齢を)重ね(ると|るにつれ).*ものです/ },
];

/** Hedges and lecture endings that pile up in AI prose; each is fine once per chapter. */
const AI_PHRASES: { label: string; pattern: RegExp; max: number }[] = [
  { label: '〜ではないでしょうか', pattern: /ではないでしょうか/g, max: 1 },
  { label: '〜と言えるでしょう', pattern: /と言えるでしょう/g, max: 1 },
  { label: '大切なのは／大事なのは', pattern: /(大切|大事|重要)なのは/g, max: 1 },
  { label: '〜ことが大切です', pattern: /ことが(大切|大事|重要)です/g, max: 1 },
  { label: '文頭の「実は」', pattern: /(^|\n)実は/g, max: 1 },
  { label: '文頭の「つまり」', pattern: /(^|\n)つまり/g, max: 1 },
];

/** Rhythm: enough sentences to judge, and how even their lengths may be before it reads as a drone. */
const RHYTHM_MIN_SENTENCES = 8;
const RHYTHM_MIN_SPREAD = 0.25;
const SHORT_LINE_CHARS = 15;

function count(text: string, pattern: RegExp): number {
  return text.match(pattern)?.length ?? 0;
}

function compact(text: string): string {
  return text.replace(/[\s、。，．,.！？!?「」『』（）()・…ー〜~]/g, '');
}

function windows(text: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i + size <= text.length; i++) out.push(text.slice(i, i + size));
  return out;
}

/** Sentences that repeat a passage from an earlier chapter, or from earlier in this chapter. */
function repeatedPassages(sentences: string[], previous: string[][]): string[] {
  const earlier = new Set(previous.flat().flatMap(sentence => windows(compact(sentence), REPEAT_WINDOW)));
  const thisChapter = new Set<string>();
  const found: string[] = [];
  for (const sentence of sentences) {
    const text = compact(sentence);
    const own = windows(text, REPEAT_WINDOW_SAME_CHAPTER);
    if (windows(text, REPEAT_WINDOW).some(w => earlier.has(w)) || own.some(w => thisChapter.has(w))) {
      found.push(sentence);
    }
    for (const w of own) thisChapter.add(w);
  }
  return found;
}

/** Sentences that share a run of `SOURCE_COPY_WINDOW` characters with the reference transcript. */
export function sourceCopiedSentences(sentences: string[], source: string): string[] {
  const sourceWindows = new Set(windows(compact(source), SOURCE_COPY_WINDOW));
  if (sourceWindows.size === 0) return [];
  return sentences.filter(sentence => windows(compact(sentence), SOURCE_COPY_WINDOW).some(w => sourceWindows.has(w)));
}

export interface ChapterCheckInput {
  sentences: string[];
  /** Sentences of the chapters already accepted, in order. */
  previous: string[][];
  targetChars: number;
  /** Reference video transcript; sentences copying its wording are sent back. */
  source?: string;
}

/** Sentences spoken in roughly the first 30 seconds of the video (beats skipped). */
export function hookSentences(firstChapter: string[]): string[] {
  const out: string[] = [];
  let chars = 0;
  for (const sentence of firstChapter) {
    if (isBeatMark(sentence)) continue;
    if (chars >= HOOK_CHARS) break;
    out.push(sentence);
    chars += sentence.length;
  }
  return out;
}

/** Stock openers in the first 30 seconds. */
export function hookProblems(firstChapter: string[]): string[] {
  const hook = hookSentences(firstChapter);
  const found = HOOK_CLICHES.flatMap(({ label, pattern }) => {
    const hit = hook.find(sentence => pattern.test(sentence));
    return hit ? [`「${label}」（${hit.slice(0, 24)}…）`] : [];
  });
  return found.length
    ? [
        `冒頭30秒に決まり文句や前置きがある: ${found.join('')}。前置きを削り、最初の文を視聴者が思い当たる具体的な場面か人物のセリフにして、この動画でわかることを短く約束する`,
      ]
    : [];
}

/** AI-sounding hedges over their per-chapter limit, and a drone of same-length sentences. */
export function rhythmProblems(spoken: string[]): string[] {
  const problems: string[] = [];
  const lined = spoken.join('\n');
  for (const { label, pattern, max } of AI_PHRASES) {
    const n = count(lined, pattern);
    if (n > max) problems.push(`「${label}」が${n}回ある（${max}回まで）。言い切るか、場面で見せる`);
  }
  if (spoken.length >= RHYTHM_MIN_SENTENCES) {
    const lengths = spoken.map(sentence => sentence.length);
    const mean = lengths.reduce((a, b) => a + b, 0) / lengths.length;
    const spread = Math.sqrt(lengths.reduce((a, b) => a + (b - mean) ** 2, 0) / lengths.length) / mean;
    const short = lengths.filter(n => n <= SHORT_LINE_CHARS).length;
    if (spread < RHYTHM_MIN_SPREAD || short === 0) {
      problems.push(
        '文の長さがそろいすぎて単調に聞こえる。15字以内の短い一文（気づき・セリフ・言い切り）を混ぜ、説明の長い文と交互にする',
      );
    }
  }
  return problems;
}

/** （間） lines: not too many, never two in a row, never opening a chapter. */
export function beatProblems(sentences: string[]): string[] {
  const problems: string[] = [];
  const beats = sentences.filter(isBeatMark).length;
  if (beats > MAX_BEATS_PER_CHAPTER) problems.push(`（間）が${beats}つある（1章に${MAX_BEATS_PER_CHAPTER}つまで）`);
  if (sentences.length && isBeatMark(sentences[0]!)) problems.push('章の最初に（間）がある。間は文のあとに置く');
  if (sentences.some((s, i) => i > 0 && isBeatMark(s) && isBeatMark(sentences[i - 1]!))) problems.push('（間）が2行続いている');
  return problems;
}

/** Problems in Japanese, ready to send back to the LLM. Empty when the chapter passes. */
export function chapterProblems({ sentences: lines, previous: previousLines, targetChars, source }: ChapterCheckInput): string[] {
  const sentences = lines.filter(line => !isBeatMark(line));
  const previous = previousLines.map(chapter => chapter.filter(line => !isBeatMark(line)));
  const text = sentences.join('');
  const problems: string[] = [];
  if (previous.length === 0) problems.push(...hookProblems(sentences));
  problems.push(...rhythmProblems(sentences), ...beatProblems(lines));

  const copied = source ? sourceCopiedSentences(sentences, source) : [];
  if (copied.length) {
    problems.push(
      `参考動画とほぼ同じ言い回しの文が${copied.length}文ある。研究や話題は同じでよいが、説明の文・具体例・セリフは自分の言葉と別の場面で書き直す: ` +
        copied.slice(0, SOURCE_COPY_QUOTES).map(s => `「${s}」`).join(''),
    );
  }

  const templates = TEMPLATE_PHRASES.filter(phrase => text.includes(phrase));
  if (templates.length) problems.push(`決まった型の言い回しを使っている: ${templates.map(p => `「${p}」`).join('')}`);

  for (const { label, pattern, max } of MOOD_WORDS) {
    const n = count(text, pattern);
    if (n > max) problems.push(`「${label}」が${n}回ある（${max}回まで）`);
  }
  const soft = count(text, SOFT_ENDINGS);
  if (soft > MAX_SOFT_ENDINGS) problems.push(`文末の「ですよ」「のですね」が${soft}回ある（${MAX_SOFT_ENDINGS}回まで）`);

  if (PLACEHOLDER.test(text)) problems.push('〇〇・××のような伏せ字がある。具体的な名前にする');
  if (LATIN.test(text)) problems.push('英字がある。カタカナか日本語にする');

  const repeats = repeatedPassages(sentences, previous);
  if (repeats.length) {
    problems.push(`前に書いた文や例とほぼ同じ文がある: ${repeats.slice(0, 3).map(s => `「${s}」`).join('')}`);
  }

  const opensWithQuestion = (chapter: string[]) => QUESTION_OPENING.test(chapter.find(line => !isBeatMark(line)) ?? '');
  if (opensWithQuestion(sentences) && previous.filter(opensWithQuestion).length >= MAX_QUESTION_OPENINGS) {
    problems.push(`「〜ありませんか」で始まる章がすでに${MAX_QUESTION_OPENINGS}つある。別の入り方にする`);
  }

  if (text.length < targetChars * LENGTH_MIN_RATIO) {
    problems.push(`${text.length}字しかない（目安${targetChars}字）。繰り返しではなく、場面や具体例を足す`);
  } else if (text.length > targetChars * LENGTH_MAX_RATIO) {
    problems.push(`${text.length}字ある（目安${targetChars}字）。重複や一般論を削る`);
  }
  return problems;
}

export function chapterFixPrompt(chapterNumber: number, problems: string[]): string {
  return [
    `第${chapterNumber}章に次の問題があります:`,
    ...problems.map(problem => `- ${problem}`),
    '',
    '内容と流れは保ったまま、問題を直して第' + chapterNumber + '章の全文を書き直してください。',
    `出力はテキストのコードブロック1つだけ。1行に1文。間を置く行は「${BEAT_MARK}」だけにする。説明文は不要。`,
  ].join('\n');
}
