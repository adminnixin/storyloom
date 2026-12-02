/**
 * The story bible: free Markdown the author owns. Guidance comments (`<!-- … -->`) are
 * removed, and so is a file's own top heading, since prompts add their own headings.
 * Character and world cards may carry front matter (id, name, aliases); files whose
 * names start with "_" are templates and are skipped.
 */
import path from "node:path";
import { splitFrontMatter } from "../config/front-matter.ts";
import { z } from "zod";
import { formatIssue, parseYaml } from "../config/yaml.ts";
import { t } from "../i18n/index.ts";
import { listFileNames, readTextFileIfExists } from "../io/fs.ts";
import type { BookPaths } from "./paths.ts";

export const BIBLE_SECTIONS = ["premise", "style", "rules", "outline", "focus"] as const;
export type BibleSection = (typeof BIBLE_SECTIONS)[number];

export interface BibleCard {
  id: string;
  name: string;
  aliases: string[];
  text: string;
  file: string;
}

export interface Bible extends Record<BibleSection, string> {
  characters: BibleCard[];
  world: BibleCard[];
}

const cardFrontMatter = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  aliases: z.array(z.string()).optional(),
});

/** A bible file with front matter that cannot be read. */
export class BibleError extends Error {
  readonly lines: string[];

  constructor(lines: string[]) {
    super(lines.join("\n"));
    this.name = "BibleError";
    this.lines = lines;
  }
}

export async function loadBible(paths: BookPaths): Promise<Bible> {
  const sections = {} as Record<BibleSection, string>;
  for (const section of BIBLE_SECTIONS) {
    const text = await readTextFileIfExists(path.join(paths.bible, `${section}.md`));
    sections[section] = text === undefined ? "" : cleanMarkdown(text);
  }
  return {
    ...sections,
    characters: await loadCards(path.join(paths.bible, "characters")),
    world: await loadCards(path.join(paths.bible, "world")),
  };
}

async function loadCards(dir: string): Promise<BibleCard[]> {
  const cards: BibleCard[] = [];
  for (const name of await listFileNames(dir)) {
    if (!name.endsWith(".md") || name.startsWith("_")) continue;
    const file = path.join(dir, name);
    const text = (await readTextFileIfExists(file)) ?? "";
    const parsed = splitFrontMatter(text);
    const front = parseYaml(parsed.matter || "{}", file, cardFrontMatter);
    if (!front.ok)
      throw new BibleError([
        t("bible.error.frontMatter", { file }),
        ...front.issues.map((issue) => `  ${formatIssue(issue, file)}`),
      ]);
    const id = (front.value.id ?? name.replace(/\.md$/u, "")).normalize("NFC");
    cards.push({
      id,
      name: front.value.name ?? id,
      aliases: front.value.aliases ?? [],
      text: cleanMarkdown(parsed.content),
      file,
    });
  }
  return cards;
}

/** Drops comments and the leading `# Heading`; whitespace-only text becomes "". */
export function cleanMarkdown(text: string): string {
  const withoutComments = text.normalize("NFC").replace(/<!--[\s\S]*?-->/gu, "");
  const withoutTitle = withoutComments.replace(/^\s*#[ \t][^\n]*\n?/u, "");
  return withoutTitle.replace(/\n{3,}/gu, "\n\n").trim();
}
