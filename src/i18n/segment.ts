/**
 * Length counting that works for every script. Text is never split on spaces:
 * Intl.Segmenter finds words (or characters) the way the language defines them.
 */

export type LengthUnit = "words" | "characters";

/**
 * Scripts written without spaces between words, so length is counted in characters.
 * (CJK, Thai, Lao, Khmer and Myanmar; Korean is counted in characters by convention.)
 */
const CHARACTER_SCRIPTS: ReadonlySet<string> = new Set([
  "Hans",
  "Hant",
  "Hani",
  "Jpan",
  "Hira",
  "Kana",
  "Kore",
  "Hang",
  "Thai",
  "Laoo",
  "Khmr",
  "Mymr",
]);

/** Resolves `lengthUnit: auto` from the book's language tag. */
export function resolveLengthUnit(
  language: string,
  unit: LengthUnit | "auto" = "auto",
): LengthUnit {
  if (unit !== "auto") return unit;
  try {
    const script = new Intl.Locale(language).maximize().script;
    return script !== undefined && CHARACTER_SCRIPTS.has(script) ? "characters" : "words";
  } catch {
    return "words";
  }
}

const VISIBLE = /[^\s\p{Cc}\p{Cf}]/u;

/** Counts words (word-like segments) or characters (visible graphemes) of NFC text. */
export function countLength(text: string, unit: LengthUnit, language: string): number {
  const normalized = text.normalize("NFC");
  if (unit === "words") {
    let count = 0;
    for (const segment of new Intl.Segmenter(language, { granularity: "word" }).segment(normalized))
      if (segment.isWordLike === true) count++;
    return count;
  }
  let count = 0;
  for (const { segment } of new Intl.Segmenter(language, { granularity: "grapheme" }).segment(
    normalized,
  ))
    if (VISIBLE.test(segment)) count++;
  return count;
}
