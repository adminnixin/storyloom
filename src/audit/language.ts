/**
 * Wrong-language detection by script: a Japanese book should be written mostly in kana and
 * kanji, a Russian one in Cyrillic. It catches drift into English or into the prompt language.
 * Two languages that share a script (Spanish and English) are left to the LLM audit.
 */
import type { AuditIssue } from "../agents/schemas.ts";
import { activeI18n, t } from "../i18n/index.ts";
import type { CheckSettings } from "./settings.ts";
import { paragraphs, snippet } from "./text.ts";

/** ISO 15924 codes that stand for several Unicode scripts. */
const SCRIPT_SETS: Readonly<Record<string, readonly string[]>> = {
  Hans: ["Han"],
  Hant: ["Han"],
  Hani: ["Han"],
  Jpan: ["Han", "Hiragana", "Katakana"],
  Kore: ["Hangul", "Han"],
};

/** Letters in the book's script, or undefined when the script is not known. */
export function scriptPattern(language: string): RegExp | undefined {
  let script: string | undefined;
  try {
    script = new Intl.Locale(language).maximize().script;
  } catch {
    return undefined;
  }
  if (script === undefined) return undefined;
  const scripts = SCRIPT_SETS[script] ?? [script];
  try {
    return new RegExp(`[${scripts.map((s) => `\\p{Script=${s}}`).join("")}]`, "u");
  } catch {
    return undefined;
  }
}

const LETTER = /\p{L}/u;

/** Letters, and how many of them are in the script. Marks (accents) are not counted. */
export function scriptShare(text: string, pattern: RegExp): { letters: number; share: number } {
  let letters = 0;
  let inScript = 0;
  for (const char of text) {
    if (!LETTER.test(char)) continue;
    letters++;
    if (pattern.test(char)) inScript++;
  }
  return { letters, share: letters === 0 ? 1 : inScript / letters };
}

export function checkLanguage(
  text: string,
  language: string,
  settings: CheckSettings["language"],
): AuditIssue[] {
  if (!settings.enabled) return [];
  const pattern = scriptPattern(language);
  if (!pattern) return [];
  const languageName = displayName(language);
  // Paragraphs are judged one by one: counting letters over the whole chapter would let a
  // few Latin words outweigh many Chinese characters.
  const judged = paragraphs(text).flatMap((paragraph, i) => {
    const part = scriptShare(paragraph.text, pattern);
    return part.letters < settings.minLetters
      ? []
      : [{ paragraph, number: i + 1, foreign: part.share < settings.paragraphShare }];
  });
  const foreign = judged.filter((p) => p.foreign);
  const share = judged.length === 0 ? 1 : 1 - foreign.length / judged.length;
  if (share < settings.minShare)
    return [
      {
        dimension: "language",
        severity: settings.severity,
        evidence: snippet(foreign[0]?.paragraph.text ?? text, 80, language),
        location: null,
        suggestion: t("audit.language.chapter", {
          share: Math.round(share * 100),
          language: languageName,
        }),
      },
    ];

  const issues: AuditIssue[] = [];
  for (const { paragraph, number } of foreign) {
    issues.push({
      dimension: "language",
      severity: settings.paragraphSeverity,
      evidence: snippet(paragraph.text, 80, language),
      location: t("audit.location.paragraph", { n: number }),
      suggestion: t("audit.language.paragraph", { language: languageName }),
    });
    if (issues.length >= settings.maxReports) break;
  }
  return issues;
}

/** The book's language, named in the UI language (the suggestion is read in that). */
function displayName(language: string): string {
  try {
    return (
      new Intl.DisplayNames([activeI18n().locale], { type: "language" }).of(language) ?? language
    );
  } catch {
    return language;
  }
}
