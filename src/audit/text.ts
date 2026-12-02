/** Text helpers shared by the code checks. Nothing here splits on spaces. */

export interface Span {
  text: string;
  /** Offset in the (NFC) chapter text. */
  start: number;
}

/**
 * Paragraphs with their offsets. Blank lines separate paragraphs; a text without any blank
 * line (common in web serials) has one paragraph per line.
 */
export function paragraphs(text: string): Span[] {
  const separator = /\n[^\S\n]*\n/u.test(text) ? /\n[^\S\n]*\n\s*/gu : /\n\s*/gu;
  const spans: Span[] = [];
  let start = 0;
  const push = (end: number) => {
    const raw = text.slice(start, end);
    const lead = raw.length - raw.trimStart().length;
    const trimmed = raw.trim();
    if (trimmed !== "") spans.push({ text: trimmed, start: start + lead });
  };
  for (const match of text.matchAll(separator)) {
    push(match.index);
    start = match.index + match[0].length;
  }
  push(text.length);
  return spans;
}

/** Sentences as Intl.Segmenter finds them for `language`, trimmed, with offsets. */
export function sentences(text: string, language: string): Span[] {
  const spans: Span[] = [];
  for (const { segment, index } of segmenter(language, "sentence").segment(text)) {
    const trimmed = segment.trim();
    if (trimmed === "") continue;
    spans.push({ text: trimmed, start: index + segment.length - segment.trimStart().length });
  }
  return spans;
}

/** The 1-based paragraph that holds `offset`. */
export function paragraphNumber(all: readonly Span[], offset: number): number {
  let number = 1;
  for (const [i, span] of all.entries()) if (span.start <= offset) number = i + 1;
  return number;
}

/** Locale-aware lower case (Turkish dotless i, …), for matching only. */
export function fold(text: string, language: string): string {
  try {
    return text.toLocaleLowerCase(language);
  } catch {
    return text.toLocaleLowerCase();
  }
}

/** At most `max` graphemes of `text`, with "…" when cut. */
export function snippet(text: string, max = 120, language = "en"): string {
  const graphemes = [...segmenter(language, "grapheme").segment(text.trim())];
  if (graphemes.length <= max) return text.trim();
  return `${graphemes
    .slice(0, max)
    .map((g) => g.segment)
    .join("")}…`;
}

const segmenters = new Map<string, Intl.Segmenter>();

export function segmenter(
  language: string,
  granularity: "grapheme" | "word" | "sentence",
): Intl.Segmenter {
  const key = `${language}|${granularity}`;
  let found = segmenters.get(key);
  if (!found) {
    try {
      found = new Intl.Segmenter(language, { granularity });
    } catch {
      found = new Intl.Segmenter(undefined, { granularity });
    }
    segmenters.set(key, found);
  }
  return found;
}

/** Scripts written without spaces between words. */
export const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

const LETTER_OR_NUMBER = /[\p{L}\p{N}\p{M}]/u;

/**
 * True when `phrase` found at `index` of `text` is a whole word or phrase: in spaced
 * scripts the characters around it must not be letters. Unspaced scripts need no check.
 */
export function atBoundary(text: string, index: number, phrase: string): boolean {
  const first = phrase.at(0) ?? "";
  const last = [...phrase].at(-1) ?? "";
  const before = [...text.slice(Math.max(0, index - 2), index)].at(-1) ?? "";
  const after = [...text.slice(index + phrase.length, index + phrase.length + 2)][0] ?? "";
  const startOk = UNSPACED.test(first) || !LETTER_OR_NUMBER.test(before);
  const endOk = UNSPACED.test(last) || !LETTER_OR_NUMBER.test(after);
  return startOk && endOk;
}
