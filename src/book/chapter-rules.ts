/**
 * `chapters.yaml`: per language, which lines start a chapter (import) and what an untitled
 * chapter is called (export). The project's file wins over the shipped one.
 */
import path from "node:path";
import { z } from "zod";
import { formatIssue, parseYaml } from "../config/yaml.ts";
import { t } from "../i18n/index.ts";
import { readTextFileIfExists } from "../io/fs.ts";
import { packageDefaultsDir } from "../io/paths.ts";
import { lexiconTags } from "../audit/lexicon.ts";

const FILE_NAME = "chapters.yaml";

const entrySchema = z.strictObject({
  split: z.array(z.string().min(1)).default([]),
  title: z.string().min(1).nullable().default(null),
});

const fileSchema = z.record(z.string(), entrySchema);

export interface ChapterRules {
  split: RegExp[];
  /** e.g. "Chapter {n}". */
  title: string;
}

/** A bad chapters.yaml or a pattern that is not a valid regex. */
export class ChapterRulesError extends Error {
  readonly lines: string[];

  constructor(lines: string[]) {
    super(lines.join("\n"));
    this.name = "ChapterRulesError";
    this.lines = lines;
  }
}

/** Compiles one pattern with the Unicode flag; throws ChapterRulesError when invalid. */
export function compilePattern(pattern: string, file = "--split"): RegExp {
  try {
    return new RegExp(pattern, "u");
  } catch (error) {
    throw new ChapterRulesError([
      t("book.chapters.badPattern", {
        file,
        pattern,
        detail: error instanceof Error ? error.message : String(error),
      }),
    ]);
  }
}

export async function loadChapterRules(
  projectRoot: string,
  language: string,
  defaultsDir: string = packageDefaultsDir,
): Promise<ChapterRules> {
  const own = path.join(projectRoot, FILE_NAME);
  const shipped = path.join(defaultsDir, FILE_NAME);
  const ownText = await readTextFileIfExists(own);
  const file = ownText === undefined ? shipped : own;
  const text = ownText ?? (await readTextFileIfExists(shipped)) ?? "";
  const parsed = parseYaml(text, file, fileSchema);
  if (!parsed.ok)
    throw new ChapterRulesError([
      t("pipeline.error.invalid", { file }),
      ...parsed.issues.map((issue) => `  ${formatIssue(issue, file)}`),
    ]);
  const entries = parsed.value;
  const all = entries.all ?? { split: [], title: null };
  const tag = lexiconTags(language).find((candidate) => Object.hasOwn(entries, candidate));
  const entry = tag === undefined ? undefined : entries[tag];
  return {
    split: [...all.split, ...(entry?.split ?? [])].map((pattern) => compilePattern(pattern, file)),
    title: entry?.title ?? all.title ?? "{n}",
  };
}

/** "Chapter {n}" → "Chapter 7". */
export function chapterTitle(rules: ChapterRules, chapter: number): string {
  return rules.title.replaceAll("{n}", String(chapter));
}
