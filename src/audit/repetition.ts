/**
 * Long word sequences (n-grams) that the draft repeats from recent chapters or from itself,
 * a common sign of a model copying its own earlier text. Words come from Intl.Segmenter; in
 * scripts without spaces each character counts as one unit.
 */
import type { AuditIssue } from "../agents/schemas.ts";
import { t } from "../i18n/index.ts";
import type { LengthUnit } from "../i18n/segment.ts";
import type { CheckSettings } from "./settings.ts";
import { fold, paragraphNumber, paragraphs, segmenter, snippet } from "./text.ts";

interface Unit {
  key: string;
  start: number;
  end: number;
}

const LETTER_OR_NUMBER = /[\p{L}\p{N}]/u;

/** The text as comparable units: folded words, or single characters. */
export function units(text: string, language: string, unit: LengthUnit): Unit[] {
  const list: Unit[] = [];
  for (const { segment, index, isWordLike } of segmenter(language, "word").segment(text)) {
    if (isWordLike !== true) continue;
    if (unit === "words") {
      list.push({ key: fold(segment, language), start: index, end: index + segment.length });
      continue;
    }
    let offset = index;
    for (const { segment: char } of segmenter(language, "grapheme").segment(segment)) {
      if (LETTER_OR_NUMBER.test(char))
        list.push({ key: fold(char, language), start: offset, end: offset + char.length });
      offset += char.length;
    }
  }
  return list;
}

const SEP = "\u0001";
const gram = (list: readonly Unit[], i: number, n: number) =>
  list
    .slice(i, i + n)
    .map((u) => u.key)
    .join(SEP);

export function checkRepetition(
  text: string,
  language: string,
  unit: LengthUnit,
  recent: readonly { number: number; text: string }[],
  settings: CheckSettings["repetition"],
): AuditIssue[] {
  if (!settings.enabled) return [];
  const n = settings.length[unit];
  const draft = units(text, language, unit);
  if (draft.length < n) return [];

  // Earlier chapters: n-gram → the latest chapter that has it.
  const earlier = new Map<string, number>();
  for (const chapter of recent.slice(-settings.chapters)) {
    const list = units(chapter.text, language, unit);
    for (let i = 0; i + n <= list.length; i++) earlier.set(gram(list, i, n), chapter.number);
  }

  // Which n-grams of the draft repeat, and where from (a chapter number, or 0 for itself).
  const seen = new Map<string, number>();
  const source: (number | undefined)[] = [];
  for (let i = 0; i + n <= draft.length; i++) {
    const key = gram(draft, i, n);
    const chapter = earlier.get(key);
    const first = seen.get(key);
    if (chapter !== undefined) source[i] = chapter;
    else if (first !== undefined && first + n <= i) source[i] = 0;
    if (first === undefined) seen.set(key, i);
  }

  // Neighbouring matches are one longer passage.
  const all = paragraphs(text);
  const issues: AuditIssue[] = [];
  for (let i = 0; i < source.length && issues.length < settings.maxReports; i++) {
    const from = source[i];
    if (from === undefined) continue;
    let last = i;
    while (source[last + 1] === from) last++;
    const start = draft[i]?.start ?? 0;
    const end = draft[last + n - 1]?.end ?? start;
    issues.push({
      dimension: "repetition",
      severity: settings.severity,
      evidence: snippet(text.slice(start, end), 160, language),
      location: t("audit.location.paragraph", { n: paragraphNumber(all, start) }),
      suggestion:
        from === 0 ? t("audit.repetition.draft") : t("audit.repetition.chapter", { chapter: from }),
    });
    i = last + n - 1;
  }
  return issues;
}
