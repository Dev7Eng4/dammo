/**
 * Hook, rhythm, beat and picture rules added to the remake prompts (2026-12). Kept as anchor + insert
 * pairs so the same change applies to the code defaults and to the prompt files on disk; an anchor
 * that is missing means the prompt was edited by hand, and that step is left alone.
 */
export interface PromptEdit {
  anchor: string;
  /** Text that replaces the anchor (usually the anchor plus something). */
  replacement: string;
}

const HOOK_LIST = '「今回は」「この動画では」「〜についてお話しします」「〜という方も多いのではないでしょうか」「誰しも一度は」「〜と言われています」';

export const STEP_1_PACING_EDITS: PromptEdit[] = [
  {
    anchor: '- The hook opens with a concrete scene the viewer recognises, then promises what the video gives them.',
    replacement:
      '- The hook opens with a concrete scene the viewer recognises, then promises what the video gives them.\n' +
      '- The hook never opens with a greeting or by announcing the topic (今回は, この動画では, 〜についてお話しします, 〜という方も多いのではないでしょうか, 誰しも一度は, 〜と言われています): its first sentence is the scene itself or a line someone says in it.',
  },
  {
    anchor: 'Length - you choose the runtime',
    replacement:
      'Pictures and pacing:\n' +
      '- The video is narrated over illustrated scenes, so plan what is on screen too. For each chapter write "visual": in English, 2-4 picture beats separated by " / ", each naming the setting, who is in the frame and their emotion. Mark the one moment that should slow down (a turn in the story, a line that should land) with "(hold)".\n' +
      '- Change the setting, time of day or framing from one chapter to the next, and give each chapter at least one close-up of an object or of hands.\n' +
      '\n' +
      'Length - you choose the runtime',
  },
  {
    anchor: '{"heading": "...", "keyPoints": ["...", "..."]}',
    replacement: '{"heading": "...", "keyPoints": ["...", "..."], "visual": "..."}',
  },
  {
    anchor: '- chapters[].keyPoints: the takeaway first, then the scene or story, then the technique with its example phrase and/or the study with its details.',
    replacement:
      '- chapters[].keyPoints: the takeaway first, then the scene or story, then the technique with its example phrase and/or the study with its details.\n' +
      '- chapters[].visual: in English, the picture beats of the chapter, one of them marked "(hold)".',
  },
];

export const STEP_2_PACING_EDITS: PromptEdit[] = [
  {
    anchor: '括弧書きは使わない。',
    replacement: '括弧書きは使わない（間を置く行の「（間）」だけは例外）。',
  },
  {
    anchor: '- 年は「二〇〇〇年」のように書き、聞いて誤解されない形にする。',
    replacement:
      '- 年は「二〇〇〇年」のように書き、聞いて誤解されない形にする。\n' +
      '\n' +
      'リズムと間:\n' +
      '- 説明の長い文と、15字以内の短い一文（気づき・セリフ・言い切り）を交互に混ぜる。同じ長さの文を3つ以上続けない。\n' +
      '- 「〜ではないでしょうか」「〜と言えるでしょう」「大切なのは」「〜ことが大切です」は1章に各1回まで。文頭の「実は」「つまり」も1章に1回まで。言い切るか、場面で見せる。\n' +
      '- 物語が動いた直後、気づきの一言のあと、重い話のあとなど、聞き手に余韻が要る所に「（間）」だけの行を置く。1章に1〜3か所。章の最初、2行続けて、毎段落には置かない。（間）は読み上げられず、無音になる。',
  },
  {
    anchor: '- 最初の2〜3文で視聴者が思い当たる具体的な場面を描き、30秒以内にこの動画でわかることを約束する。章見出しは読み上げない。',
    replacement:
      `- 最初の文は場面そのものか人物のセリフから始める。挨拶や${HOOK_LIST}のような前置きを冒頭30秒に入れない。` +
      '最初の2〜3文で視聴者が思い当たる具体的な場面を描き、30秒以内にこの動画でわかることを約束する。章見出しは読み上げない。',
  },
  {
    anchor: '出力はテキストのコードブロック1つだけ。1行に1文。説明文は不要。',
    replacement: '出力はテキストのコードブロック1つだけ。1行に1文。間を置く行は「（間）」だけにする。説明文は不要。',
  },
];

/** Applies the edits whose anchor is present once; returns the text and the anchors not found. */
export function applyPromptEdits(text: string, edits: PromptEdit[]): { text: string; missing: string[] } {
  let out = text;
  const missing: string[] = [];
  for (const { anchor, replacement } of edits) {
    if (out.includes(replacement)) continue;
    if (!out.includes(anchor)) {
      missing.push(anchor);
      continue;
    }
    out = out.replace(anchor, () => replacement);
  }
  return { text: out, missing };
}
