/**
 * `storyloom import <file>`: rebuilds the story from a manuscript written elsewhere.
 *
 * The file is split into chapters (by `chapters.yaml` or `--split`), and each chapter is
 * saved as a draft (`drafts/<n>.md`) next to a small `import.json` that lists them. Then a
 * light pipeline runs on each draft in turn: extract → settle → summarize → commit, with no
 * planner, writer, audit or review. Stopping halfway is safe: `storyloom import` with no file
 * continues with the drafts that are left, and every chapter gets its snapshot as usual.
 */
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { MessageVars } from "../i18n/index.ts";
import { countLength, resolveLengthUnit } from "../i18n/segment.ts";
import {
  listFileNames,
  movePath,
  pathExists,
  readTextFileIfExists,
  writeFileAtomic,
} from "../io/fs.ts";
import { runNextChapter, type RunResult, type RunSetup } from "../pipeline/runner.ts";
import { Run, runManifestSchema } from "../pipeline/run.ts";
import { withLock } from "../io/lock.ts";
import { contentHash } from "../io/hash.ts";
import { loadState, recoverBook } from "../state/store.ts";
import { compilePattern, loadChapterRules } from "./chapter-rules.ts";
import { chapterFile, draftFile, parseChapterName, runDir, type BookPaths } from "./paths.ts";
import type { BookConfig } from "./schema.ts";

export interface SplitChapter {
  /** The line that started the chapter, or null for a file without chapter lines. */
  heading: string | null;
  /** The chapter as it will be saved: "# heading", a blank line, then the body. */
  text: string;
}

export interface SplitResult {
  chapters: SplitChapter[];
  /** Lines before the first chapter (a title page, a table of contents), not imported. */
  skipped: number;
  /** Chapter lines with no text after them (e.g. a table of contents), dropped. */
  empty: number;
}

const HEADING_MARK = /^#{1,6}[ \t]+/u;

/** Splits a manuscript at lines that match one of `patterns` (each line is trimmed first). */
export function splitManuscript(text: string, patterns: readonly RegExp[]): SplitResult {
  const lines = text
    .normalize("NFC")
    .replace(/^\uFEFF/u, "")
    .split(/\r?\n/u);
  const starts = lines.flatMap((line, index) =>
    patterns.some((pattern) => pattern.test(line.trim())) ? [index] : [],
  );
  if (starts.length === 0) {
    const whole = text.normalize("NFC").trim();
    return { chapters: whole === "" ? [] : [{ heading: null, text: whole }], skipped: 0, empty: 0 };
  }
  const first = starts[0] ?? 0;
  const skipped = lines.slice(0, first).filter((line) => line.trim() !== "").length;
  const chapters: SplitChapter[] = [];
  let empty = 0;
  for (const [i, start] of starts.entries()) {
    const end = starts[i + 1] ?? lines.length;
    const heading = (lines[start] ?? "").trim().replace(HEADING_MARK, "");
    const body = lines
      .slice(start + 1, end)
      .join("\n")
      .trim();
    if (body === "") {
      empty++;
      continue;
    }
    chapters.push({ heading, text: `# ${heading}\n\n${body}` });
  }
  return { chapters, skipped, empty };
}

export interface ImportPreview extends SplitResult {
  /** The chapter number the first imported chapter will get. */
  firstChapter: number;
  /** Length of each chapter, in the book's unit. */
  lengths: number[];
}

/** Splits `text` for the book: with `split` (one regex) if given, else with chapters.yaml. */
export async function previewImport(
  root: string,
  paths: BookPaths,
  book: BookConfig,
  text: string,
  split: string | null,
): Promise<ImportPreview> {
  const patterns =
    split === null ? (await loadChapterRules(root, book.language)).split : [compilePattern(split)];
  const result = splitManuscript(text, patterns);
  const unit = resolveLengthUnit(book.language, book.lengthUnit);
  return {
    ...result,
    firstChapter: (await loadState(paths.state)).lastChapter + 1,
    lengths: result.chapters.map((c) => countLength(c.text, unit, book.language)),
  };
}

const manifestSchema = z.object({
  version: z.literal(1),
  id: z.string().default("legacy"),
  source: z.string(),
  first: z.int().min(1),
  last: z.int().min(1),
});

export type ImportManifest = z.infer<typeof manifestSchema>;

const manifestFile = (paths: BookPaths) => path.join(paths.dir, "import.json");

/** The import in progress. Corrupt metadata must never silently authorize another run. */
export async function pendingImport(paths: BookPaths): Promise<ImportManifest | null> {
  const text = await readTextFileIfExists(manifestFile(paths));
  if (text === undefined) return null;
  try {
    const parsed = manifestSchema.safeParse(JSON.parse(text));
    if (parsed.success && parsed.data.last >= parsed.data.first) return parsed.data;
  } catch {
    throw new ImportError("book.import.invalid");
  }
  throw new ImportError("book.import.invalid");
}

/** Why an import cannot start, as a UI message key. */
export class ImportError extends Error {
  readonly messageKey: string;
  readonly vars: MessageVars;

  constructor(messageKey: string, vars: MessageVars = {}) {
    super(messageKey);
    this.name = "ImportError";
    this.messageKey = messageKey;
    this.vars = vars;
  }
}

/** Saves the chapters as drafts and records the import, so it can run (and resume). */
export async function stageImport(
  paths: BookPaths,
  source: string,
  preview: ImportPreview,
): Promise<ImportManifest> {
  return withLock(paths.lock, async () => {
    await recoverBook(paths);
    if (await pendingImport(paths)) throw new ImportError("book.import.inProgress");
    if (preview.chapters.length === 0) throw new ImportError("book.import.nothing");
    const lastChapter = (await loadState(paths.state)).lastChapter;
    if (preview.firstChapter !== lastChapter + 1) throw new ImportError("book.import.conflict");
    for (let i = 0; i < preview.chapters.length; i++)
      if (await pathExists(runDir(paths, preview.firstChapter + i)))
        throw new ImportError("book.import.conflict");
    // Copilot drafts the author is still writing must not be overwritten.
    const existing = (await listFileNames(paths.drafts)).filter(
      (name) => name.endsWith(".md") && (parseChapterName(name) ?? Infinity) > lastChapter,
    );
    if (existing.length > 0)
      throw new ImportError("book.import.draftsExist", { dir: paths.drafts });
    for (const [i, chapter] of preview.chapters.entries())
      await writeFileAtomic(draftFile(paths, preview.firstChapter + i), `${chapter.text}\n`);
    const manifest: ImportManifest = {
      version: 1,
      id: randomUUID(),
      source,
      first: preview.firstChapter,
      last: preview.firstChapter + preview.chapters.length - 1,
    };
    await writeFileAtomic(manifestFile(paths), `${JSON.stringify(manifest, null, 2)}\n`);
    return manifest;
  });
}

export interface ImportProgress {
  chapter: number;
  first: number;
  last: number;
}

export interface ImportOutcome {
  manifest: ImportManifest;
  /** The run of each chapter imported this time, in order. */
  results: RunResult[];
  done: boolean;
}

/** Runs the light pipeline on each staged chapter, in order, until done or a run stops. */
export async function runImport(
  setup: RunSetup,
  onChapter?: (progress: ImportProgress) => void,
): Promise<ImportOutcome> {
  const manifest = await pendingImport(setup.paths);
  if (!manifest) throw new ImportError("book.import.none");
  const results: RunResult[] = [];
  for (;;) {
    const next = await withLock(setup.paths.lock, async () => {
      await recoverBook(setup.paths);
      return (await loadState(setup.paths.state)).lastChapter + 1;
    });
    if (next > manifest.last) break;
    if (next < manifest.first) throw new ImportError("book.import.conflict");
    if (!(await pathExists(draftFile(setup.paths, next))))
      throw new ImportError("book.import.missingDraft", { chapter: next });
    onChapter?.({ chapter: next, first: manifest.first, last: manifest.last });
    const result = await runNextChapter(setup, { importId: manifest.id });
    results.push(result);
    if (result.status !== "committed") return { manifest, results, done: false };
  }
  const stamp = new Date()
    .toISOString()
    .replace(/\.\d+Z$/u, "Z")
    .replaceAll(":", "-");
  await withLock(setup.paths.lock, async () => {
    await recoverBook(setup.paths);
    if (
      (await pendingImport(setup.paths))?.id !== manifest.id ||
      (await loadState(setup.paths.state)).lastChapter < manifest.last
    )
      throw new ImportError("book.import.conflict");
    for (let n = manifest.first; n <= manifest.last; n++) {
      const text = await readTextFileIfExists(chapterFile(setup.paths, n));
      const runText = await readTextFileIfExists(Run.manifestFile(setup.paths, n));
      const run = runText === undefined ? undefined : runManifestSchema.parse(JSON.parse(runText));
      if (
        !run ||
        run.importId !== manifest.id ||
        text === undefined ||
        run.draftHash !== contentHash(text)
      )
        throw new ImportError("book.import.conflict");
    }
    await movePath(
      manifestFile(setup.paths),
      path.join(setup.paths.trash, `import-${stamp}-${manifest.id}.json`),
    );
  });
  return { manifest, results, done: true };
}
