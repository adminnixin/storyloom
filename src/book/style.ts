/**
 * `storyloom style analyze <file>`: the stylist agent reads a sample of the author's writing
 * and drafts `bible/style.md`. Code measures the sample first (sentence and paragraph length,
 * dialogue share), so the guide rests on exact numbers. An existing guide moves to .trash/.
 */
import path from "node:path";
import { loadAgent } from "../agents/agent.ts";
import { dialogueShare } from "../audit/dialogue.ts";
import { DEFAULT_CHECK_SETTINGS } from "../audit/settings.ts";
import { paragraphs, sentences } from "../audit/text.ts";
import type { StoryloomConfig } from "../config/schema.ts";
import { countLength, resolveLengthUnit, type LengthUnit } from "../i18n/segment.ts";
import { movePath, readTextFileIfExists, writeFileAtomic } from "../io/fs.ts";
import type { LLMService } from "../llm/service.ts";
import { loadAuditSettings } from "../pipeline/audits.ts";
import { buildCall } from "../pipeline/steps/agent.ts";
import { bookVars } from "../pipeline/vars.ts";
import type { BookPaths } from "./paths.ts";
import type { BookConfig } from "./schema.ts";

export interface StyleInput {
  root: string;
  config: StoryloomConfig;
  paths: BookPaths;
  book: BookConfig;
  llm: LLMService;
  sample: string;
  /** The sample is cut (at a paragraph) to at most this many characters. */
  maxCharacters: number;
  now?: () => Date;
}

export interface StyleResult {
  /** The new guide. */
  file: string;
  /** Where the old guide went, when there was one with the author's text in it. */
  previous: string | null;
  /** True when the sample was longer than `maxCharacters` and was cut. */
  cut: boolean;
  stats: SampleStats;
}

export interface SampleStats {
  unit: LengthUnit;
  length: number;
  sentences: number;
  sentenceLength: number;
  paragraphs: number;
  paragraphLength: number;
  /** Percent of the text in dialogue. */
  dialogue: number;
}

/** Measures a text in the unit of the book's language. */
export function measureSample(
  text: string,
  language: string,
  unit: LengthUnit,
  marks = DEFAULT_CHECK_SETTINGS.dialogue,
): SampleStats {
  const length = countLength(text, unit, language);
  const sentenceCount = sentences(text, language).length;
  const paragraphCount = paragraphs(text).length;
  const average = (count: number) => (count === 0 ? 0 : Math.round(length / count));
  return {
    unit,
    length,
    sentences: sentenceCount,
    sentenceLength: average(sentenceCount),
    paragraphs: paragraphCount,
    paragraphLength: average(paragraphCount),
    dialogue: Math.round(dialogueShare(text, language, marks) * 100),
  };
}

/** The first paragraphs of `text` that fit in `max` characters (at least one paragraph). */
export function cutSample(text: string, max: number): { text: string; cut: boolean } {
  if (text.length <= max) return { text, cut: false };
  let end = 0;
  for (const paragraph of paragraphs(text)) {
    const next = paragraph.start + paragraph.text.length;
    if (next > max && end > 0) break;
    end = next;
  }
  return { text: text.slice(0, end), cut: true };
}

const COMMENT = /<!--[\s\S]*?-->/gu;

/** True when a guide holds more than the template: text besides headings and comments. */
export function hasAuthorText(markdown: string): boolean {
  return markdown
    .replace(COMMENT, "")
    .split(/\r?\n/u)
    .some((line) => line.trim() !== "" && !/^#{1,6}\s/u.test(line.trim()));
}

export async function analyzeStyle(input: StyleInput): Promise<StyleResult> {
  const { paths, book, config } = input;
  const unit = resolveLengthUnit(book.language, book.lengthUnit);
  const sample = cutSample(input.sample.normalize("NFC").trim(), input.maxCharacters);
  const { checks } = await loadAuditSettings(input.root);
  const stats = measureSample(sample.text, book.language, unit, checks.dialogue);

  const agent = await loadAgent("stylist", {
    bookDir: paths.dir,
    projectRoot: input.root,
    promptsLocale: config.prompts.locale,
  });
  const vars = {
    book: bookVars(paths.id, book, config.prompts.locale),
    sample: sample.text,
    stats,
  };
  const result = await input.llm.complete(buildCall(agent, vars));
  const guide = result.text.trim();
  if (guide === "") throw new StyleError();

  const file = path.join(paths.bible, "style.md");
  const old = await readTextFileIfExists(file);
  let previous: string | null = null;
  if (old !== undefined && hasAuthorText(old)) {
    const stamp = (input.now ?? (() => new Date()))()
      .toISOString()
      .replace(/\.\d+Z$/u, "Z")
      .replaceAll(":", "-");
    previous = path.join(paths.trash, `style-${stamp}.md`);
    await movePath(file, previous);
  }
  // Keep the template's heading ("# Style", or its translation) if the guide has none.
  const heading = /^#[ \t][^\n]*/u.exec(old ?? "")?.[0] ?? "# Style";
  const titled = /^#[ \t]/u.test(guide) ? guide : `${heading}\n\n${guide}`;
  await writeFileAtomic(file, `${titled}\n`);
  return { file, previous, cut: sample.cut, stats };
}

/** The stylist returned nothing. */
export class StyleError extends Error {
  constructor() {
    super("the stylist returned no text");
    this.name = "StyleError";
  }
}
