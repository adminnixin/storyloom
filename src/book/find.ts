import path from "node:path";
import { parseYaml, type ValidationIssue } from "../config/yaml.ts";
import type { MessageVars } from "../i18n/index.ts";
import { listDirNames, pathExists, readTextFile } from "../io/fs.ts";
import { BOOKS_DIR, bookPaths, type BookPaths } from "./paths.ts";
import { bookSchema, type BookConfig } from "./schema.ts";

export interface LoadedBook {
  paths: BookPaths;
  book: BookConfig;
}

export type BookLookup =
  | ({ ok: true } & LoadedBook)
  | { ok: false; messageKey: string; vars: MessageVars; file?: string; issues?: ValidationIssue[] };

/** Ids of the books in a project (folders in books/ that hold a book.yaml). */
export async function listBooks(projectRoot: string): Promise<string[]> {
  const names = await listDirNames(path.join(projectRoot, BOOKS_DIR));
  const books: string[] = [];
  for (const name of names) {
    if (name.startsWith(".") || name.includes(".staging-")) continue;
    if (await pathExists(bookPaths(projectRoot, name).bookFile)) books.push(name);
  }
  return books;
}

/**
 * Finds the book to work on: the one named by `id`, or the only book in the project.
 * With several books and no id, the user has to choose with --book.
 */
export async function resolveBook(projectRoot: string, id?: string): Promise<BookLookup> {
  const books = await listBooks(projectRoot);
  if (id === undefined) {
    if (books.length === 0) return { ok: false, messageKey: "book.error.none", vars: {} };
    if (books.length > 1)
      return { ok: false, messageKey: "book.error.choose", vars: { books: books.join(", ") } };
  } else if (!books.includes(id)) {
    return {
      ok: false,
      messageKey: "book.error.notFound",
      vars: { id, books: books.join(", ") || "—" },
    };
  }
  const paths = bookPaths(projectRoot, id ?? books[0] ?? "");
  const parsed = parseYaml(await readTextFile(paths.bookFile), paths.bookFile, bookSchema);
  if (!parsed.ok)
    return {
      ok: false,
      messageKey: "book.error.invalid",
      vars: { file: paths.bookFile },
      file: paths.bookFile,
      issues: parsed.issues,
    };
  return { ok: true, paths, book: parsed.value };
}
