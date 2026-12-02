/**
 * Lexicons: `lexicons/<lang>/cliches.txt` and `overused-openers.txt`, one phrase per line
 * (`#` starts a comment). A project's own `lexicons/` folder wins over the shipped one. A
 * language with no file skips that check; the LLM audit still runs.
 */
import path from "node:path";
import type { AuditIssue } from "../agents/schemas.ts";
import { t } from "../i18n/index.ts";
import { readTextFileIfExists } from "../io/fs.ts";
import { packageDefaultsDir } from "../io/paths.ts";
import type { CheckSettings } from "./settings.ts";
import {
  atBoundary,
  fold,
  paragraphNumber,
  paragraphs,
  segmenter,
  sentences,
  snippet,
} from "./text.ts";

export interface Lexicon {
  /** null when there is no file for the language. */
  cliches: string[] | null;
  openers: string[] | null;
}

/** "zh-Hans-CN" → ["zh-Hans-CN", "zh-Hans", "zh"]: the most specific folder first. */
export function lexiconTags(language: string): string[] {
  try {
    const locale = new Intl.Locale(language);
    const maximized = locale.maximize();
    const tags = [
      locale.toString(),
      `${locale.language}-${maximized.script ?? ""}`,
      locale.language,
    ];
    return [...new Set(tags.filter((tag) => !tag.endsWith("-")))];
  } catch {
    return [language];
  }
}

export async function loadLexicon(
  projectRoot: string,
  language: string,
  defaultsDir: string = packageDefaultsDir,
): Promise<Lexicon> {
  const dirs = [path.join(projectRoot, "lexicons"), path.join(defaultsDir, "lexicons")];
  const find = async (name: string): Promise<string[] | null> => {
    for (const dir of dirs)
      for (const tag of lexiconTags(language)) {
        const text = await readTextFileIfExists(path.join(dir, tag, name));
        if (text !== undefined) return parseLexicon(text);
      }
    return null;
  };
  return { cliches: await find("cliches.txt"), openers: await find("overused-openers.txt") };
}

export function parseLexicon(text: string): string[] {
  return text
    .normalize("NFC")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

/** Each listed phrase that the text uses, once per phrase, with its count. */
export function checkCliches(
  text: string,
  language: string,
  phrases: readonly string[] | null,
  settings: CheckSettings["lexicon"],
): AuditIssue[] {
  if (!settings.enabled || !phrases || phrases.length === 0) return [];
  const all = paragraphs(text);
  const found = new Map<string, { count: number; evidence: string; offset: number }>();
  for (const sentence of sentences(text, language)) {
    const folded = fold(sentence.text, language);
    for (const phrase of phrases) {
      const needle = fold(phrase, language);
      let from = 0;
      for (;;) {
        const index = folded.indexOf(needle, from);
        if (index < 0) break;
        from = index + needle.length;
        if (!atBoundary(folded, index, needle)) continue;
        const entry = found.get(phrase);
        if (entry) entry.count++;
        else
          found.set(phrase, {
            count: 1,
            evidence: snippet(sentence.text, 120, language),
            offset: sentence.start,
          });
      }
    }
  }
  return [...found.entries()].slice(0, settings.maxReports).map(([phrase, entry]) => ({
    dimension: "lexicon",
    severity: settings.severity,
    evidence: entry.evidence,
    location: t("audit.location.paragraph", { n: paragraphNumber(all, entry.offset) }),
    suggestion: t("audit.lexicon.cliche", { phrase, count: entry.count }),
  }));
}

const LEADING_PUNCTUATION = /^[\p{P}\p{S}\s]+/u;

/** The sentence's first word, folded, without leading quotes or dashes. */
function firstWord(sentence: string, language: string): string | undefined {
  const body = sentence.replace(LEADING_PUNCTUATION, "");
  for (const { segment, isWordLike } of segmenter(language, "word").segment(body))
    if (isWordLike === true) return fold(segment, language);
  return undefined;
}

/**
 * Sentences that start the same way too often: a listed opener used `minCount` times or
 * more, or any first word that starts more than `maxShare` of the sentences.
 */
export function checkOpeners(
  text: string,
  language: string,
  openers: readonly string[] | null,
  settings: CheckSettings["openers"],
): AuditIssue[] {
  if (!settings.enabled) return [];
  const all = paragraphs(text);
  const list = sentences(text, language);
  const issues: AuditIssue[] = [];
  const issue = (word: string, count: number, offset: number, evidence: string) => ({
    dimension: "openers",
    severity: settings.severity,
    evidence: snippet(evidence, 120, language),
    location: t("audit.location.paragraph", { n: paragraphNumber(all, offset) }),
    suggestion: t("audit.openers.repeated", { word, count, total: list.length }),
  });

  const listed = new Set<string>();
  for (const opener of openers ?? []) {
    const needle = fold(opener, language);
    const hits = list.filter((sentence) => {
      const body = fold(sentence.text.replace(LEADING_PUNCTUATION, ""), language);
      return body.startsWith(needle) && atBoundary(body, 0, needle);
    });
    const first = hits[0];
    if (first && hits.length >= settings.minCount) {
      listed.add(needle);
      issues.push(issue(opener, hits.length, first.start, first.text));
    }
  }

  if (list.length >= settings.minSentences) {
    const counts = new Map<string, { count: number; first: (typeof list)[number] }>();
    for (const sentence of list) {
      const word = firstWord(sentence.text, language);
      if (word === undefined) continue;
      const entry = counts.get(word);
      if (entry) entry.count++;
      else counts.set(word, { count: 1, first: sentence });
    }
    for (const [word, entry] of counts)
      if (!listed.has(word) && entry.count / list.length > settings.maxShare)
        issues.push(issue(word, entry.count, entry.first.start, entry.first.text));
  }
  return issues;
}
