/**
 * Scene images always fill the whole frame: the subtitles are drawn over the picture. A prompt that asks
 * for room for subtitles ("generous empty space in the lower third", "space for subtitles", "copy space")
 * makes the image model paint a literal blank band at the edge, so such clauses are taken out of every
 * scene prompt (whether a style rule, a prompt template or the LLM wrote them).
 */

/** An empty area asked for on purpose. */
const SPACE_RE =
  /\b(?:empty|open|negative|blank|clear|free|copy)\s+(?:floor\s+|top\s+|bottom\s+)?(?:space|area|band|strip|zone)\b|\bkept\s+(?:clear|empty)\b|\b(?:space|room|area)\s+for\s+(?:the\s+)?(?:subtitles?|captions?|text|titles?)\b/i;
/** …at an edge, or for text. Empty space "between them" or "on both sides" is composition, not a band. */
const EDGE_RE = /\b(?:lower|upper|bottom|top)\b|\bsubtitles?\b|\bcaptions?\b|\btext\b|\bcopy\s+space\b/i;

/** "no blank band at the bottom", "without empty space": a rule against the band, kept. */
const NEGATION_RE = /\b(?:no|without|never|not|avoid)\b/i;

function isSubtitleSpaceClause(clause: string): boolean {
  const space = SPACE_RE.exec(clause);
  if (!space || !EDGE_RE.test(clause)) return false;
  return !NEGATION_RE.test(clause.slice(0, space.index));
}

/** Clauses (split at , ; .) that ask for an empty band for subtitles. */
export function findSubtitleSpace(prompt: string): string[] {
  return prompt
    .split(/[,;.]/)
    .map(clause => clause.trim())
    .filter(clause => clause && isSubtitleSpaceClause(clause));
}

/** The prompt without its "room for subtitles" clauses; anything else is kept as written. */
export function stripSubtitleSpace(prompt: string): string {
  if (findSubtitleSpace(prompt).length === 0) return prompt;
  const parts = prompt.split(/([,;.])/);
  const kept: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const clause = parts[i] ?? '';
    const separator = parts[i + 1] ?? '';
    if (isSubtitleSpaceClause(clause)) {
      // Keep a sentence end ("…third. Next") so the next sentence still starts cleanly.
      if (separator === '.' && kept.length > 0) kept[kept.length - 1] = kept[kept.length - 1]!.replace(/[,;]$/, '.');
      continue;
    }
    kept.push(clause + separator);
  }
  return kept
    .join('')
    .replace(/\s+([,;.])/g, '$1')
    .replace(/([,;])\s*(?=[,;.]|$)/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
