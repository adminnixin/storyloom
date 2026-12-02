/**
 * `storyloom book new --brief <file>`: the architect agent turns the author's brief into a
 * first bible and the starting state (chapter 0). Code writes the files from the validated
 * JSON; the state goes through the same delta checks as every chapter.
 */
import path from "node:path";
import { stringify } from "yaml";
import { loadAgent } from "../agents/agent.ts";
import { architectOutputSchema } from "../agents/schemas.ts";
import type { StoryloomConfig } from "../config/schema.ts";
import { readTextFileIfExists, writeFileAtomic } from "../io/fs.ts";
import type { LLMService } from "../llm/service.ts";
import { buildCall } from "../pipeline/steps/agent.ts";
import { bookVars } from "../pipeline/vars.ts";
import { normalizeId, type ApplyResult } from "../state/apply.ts";
import { commitDelta } from "../state/store.ts";
import { BIBLE_SECTIONS } from "./bible.ts";
import type { BookPaths } from "./paths.ts";
import type { BookConfig } from "./schema.ts";

export interface ArchitectInput {
  root: string;
  config: StoryloomConfig;
  paths: BookPaths;
  book: BookConfig;
  llm: LLMService;
  brief: string;
}

export interface ArchitectResult {
  /** Bible files written, relative to the book folder. */
  files: string[];
  state: ApplyResult;
}

export async function runArchitect(input: ArchitectInput): Promise<ArchitectResult> {
  const { paths, book, config } = input;
  const agent = await loadAgent("architect", {
    bookDir: paths.dir,
    projectRoot: input.root,
    promptsLocale: config.prompts.locale,
  });
  const vars = {
    book: bookVars(paths.id, book, config.prompts.locale),
    brief: input.brief.normalize("NFC"),
  };
  const { value } = await input.llm.completeJson(buildCall(agent, vars), architectOutputSchema, {
    name: "ArchitectOutput",
  });

  const files: string[] = [];
  const write = async (relative: string, text: string) => {
    await writeFileAtomic(path.join(paths.bible, relative), `${text.trim()}\n`);
    files.push(path.join("bible", relative));
  };

  for (const section of BIBLE_SECTIONS) {
    // Keep the template's heading ("# Premise") unless the architect wrote its own.
    const existing = (await readTextFileIfExists(path.join(paths.bible, `${section}.md`))) ?? "";
    const heading = /^#[ \t][^\n]*/u.exec(existing)?.[0];
    const text = value[section].trim();
    await write(`${section}.md`, heading && !text.startsWith("#") ? `${heading}\n\n${text}` : text);
  }
  const card = (front: Record<string, unknown>, name: string, body: string) =>
    `---\n${stringify(front).trim()}\n---\n\n# ${name}\n\n${body.trim()}`;
  for (const [index, character] of value.characters.entries()) {
    const id = normalizeId(character.id) || `character-${index + 1}`;
    await write(
      path.join("characters", `${id}.md`),
      card(
        { id, name: character.name, aliases: character.aliases },
        character.name,
        character.card,
      ),
    );
  }
  for (const [index, entry] of value.world.entries()) {
    const id = normalizeId(entry.id) || `world-${index + 1}`;
    await write(
      path.join("world", `${id}.md`),
      card({ id, name: entry.name }, entry.name, entry.text),
    );
  }

  const state = await commitDelta(
    paths,
    { version: 1, chapter: 0, operations: value.operations },
    { language: book.language, customTypes: config.state.customTypes },
  );
  return { files, state };
}
