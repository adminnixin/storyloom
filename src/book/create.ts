import path from "node:path";
import { parseDocument } from "yaml";
import { parseYaml } from "../config/yaml.ts";
import type { MessageVars } from "../i18n/index.ts";
import { canonicalizeLocale, matchLocale } from "../i18n/locale.ts";
import { resolveLengthUnit, type LengthUnit } from "../i18n/segment.ts";
import { createDirectoryAtomic } from "../io/atomic.ts";
import {
  copyDirectory,
  ensureDir,
  listDirNames,
  listFilesRecursive,
  pathExists,
  readTextFile,
  writeTextFile,
} from "../io/fs.ts";
import { packageDefaultsDir } from "../io/paths.ts";
import { saveState } from "../state/store.ts";
import { emptyState } from "../state/schema.ts";
import { bookIdFromTitle, bookIdProblem } from "./id.ts";
import { bookPaths, type BookPaths } from "./paths.ts";
import { bookSchema, type BookConfig, type BookMode } from "./schema.ts";

export interface NewBookOptions {
  title: string;
  /** BCP-47 tag of the book's language. */
  language: string;
  genre?: string | null;
  mode?: BookMode;
  /** Folder name; derived from the title when missing. */
  id?: string;
  now?: Date;
}

export interface CreatedBook {
  paths: BookPaths;
  book: BookConfig;
  lengthUnit: LengthUnit;
  /** Files created, relative to the book folder. */
  files: string[];
}

/** Why a book could not be created, as a UI message key. */
export class BookError extends Error {
  readonly messageKey: string;
  readonly vars: MessageVars;

  constructor(messageKey: string, vars: MessageVars = {}) {
    super(messageKey);
    this.name = "BookError";
    this.messageKey = messageKey;
    this.vars = vars;
  }
}

/**
 * Creates `books/<id>/` with book.yaml, a bible from the templates and an empty state.
 * The folder is built aside and renamed into place, so a failure leaves nothing behind.
 */
export async function createBook(
  projectRoot: string,
  options: NewBookOptions,
  defaultsDir: string = packageDefaultsDir,
): Promise<CreatedBook> {
  const title = options.title.normalize("NFC").trim();
  if (title === "") throw new BookError("book.error.noTitle");
  const language = canonicalizeLocale(options.language);
  if (language === undefined)
    throw new BookError("config.error.invalidLocale", { value: options.language });

  const id = (options.id ?? bookIdFromTitle(title, language)).normalize("NFC");
  const problem = bookIdProblem(id);
  if (problem) throw new BookError(`book.error.id.${problem}`, { id });
  const paths = bookPaths(projectRoot, id);
  if (await pathExists(paths.dir)) throw new BookError("book.error.exists", { id });

  const roots = [path.join(projectRoot, "templates"), path.join(defaultsDir, "templates")];
  const bibleTemplate = await findBibleTemplate(roots, language);
  const bookText = renderBookYaml(
    await readTextFile(await firstExisting(roots.map((r) => path.join(r, "book.yaml")))),
    {
      title,
      language,
      genre: options.genre?.trim() || null,
      mode: options.mode ?? "assisted",
      created: (options.now ?? new Date()).toISOString().slice(0, 10),
    },
  );
  const parsed = parseYaml(bookText, paths.bookFile, bookSchema);
  if (!parsed.ok) throw new BookError("book.error.invalid", { file: paths.bookFile });

  await createDirectoryAtomic(paths.dir, async (staging) => {
    await writeTextFile(path.join(staging, "book.yaml"), bookText);
    if (bibleTemplate) await copyDirectory(bibleTemplate, path.join(staging, "bible"));
    else await ensureDir(path.join(staging, "bible"));
    await saveState(path.join(staging, "state"), emptyState(), { language });
    for (const folder of ["chapters", "runs", "snapshots"])
      await ensureDir(path.join(staging, folder));
  });

  return {
    paths,
    book: parsed.value,
    lengthUnit: resolveLengthUnit(language, parsed.value.lengthUnit),
    files: await listFilesRecursive(paths.dir),
  };
}

/** Sets the given fields in the book.yaml template, keeping its comments. */
function renderBookYaml(template: string, values: Record<string, string | null>): string {
  const doc = parseDocument(template);
  for (const [key, value] of Object.entries(values)) doc.set(key, value);
  return doc.toString();
}

/**
 * A bible template in the book's language wins (templates/<tag>/bible), from the project
 * or the shipped defaults; otherwise the plain templates/bible.
 */
async function findBibleTemplate(
  roots: readonly string[],
  language: string,
): Promise<string | undefined> {
  for (const root of roots) {
    const localized: string[] = [];
    for (const name of await listDirNames(root))
      if (await pathExists(path.join(root, name, "bible"))) localized.push(name);
    const match = matchLocale(language, localized, "");
    if (match !== "") return path.join(root, match, "bible");
  }
  for (const root of roots)
    if (await pathExists(path.join(root, "bible"))) return path.join(root, "bible");
  return undefined;
}

async function firstExisting(files: readonly string[]): Promise<string> {
  for (const file of files) if (await pathExists(file)) return file;
  throw new BookError("book.error.noTemplate", { file: files.at(-1) ?? "" });
}
