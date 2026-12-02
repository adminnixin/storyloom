/**
 * Books and chapter runs for the desktop app: the same steps `book new` and `write next`
 * take, with results as plain data and errors as lines in the UI language.
 */
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { runArchitect } from "../book/architect.ts";
import { createBook } from "../book/create.ts";
import { EXPORT_FORMATS, exportToFile, type ExportResult } from "../book/export.ts";
import { pendingImport, previewImport, runImport, stageImport } from "../book/import.ts";
import { analyzeStyle } from "../book/style.ts";
import { listBooks, resolveBook, type LoadedBook } from "../book/find.ts";
import { chapterFile, draftFile, parseChapterName, runDir } from "../book/paths.ts";
import { BOOK_MODES, type BookConfig } from "../book/schema.ts";
import { describeKnownError } from "../cli/context.ts";
import { createLLMFactory } from "../cli/llm.ts";
import { describeProgress } from "../cli/run-ui.ts";
import { formatConfigIssue, loadConfig } from "../config/load.ts";
import type { StoryloomConfig } from "../config/schema.ts";
import { t } from "../i18n/index.ts";
import { countLength, resolveLengthUnit, type LengthUnit } from "../i18n/segment.ts";
import {
  listFileNames,
  listFilesRecursive,
  pathExists,
  readTextFile,
  readTextFileIfExists,
  writeFileAtomic,
} from "../io/fs.ts";
import { withLock } from "../io/lock.ts";
import { contentHash } from "../io/hash.ts";
import { LLMError } from "../llm/errors.ts";
import type { GateDecision, GateView } from "../pipeline/gate.ts";
import { createRegistry } from "../pipeline/registry.ts";
import { runNextChapter, type RunResult, type RunSetup } from "../pipeline/runner.ts";
import type { ProgressEvent } from "../pipeline/types.ts";
import { formatStateIssue } from "../state/issues.ts";
import { loadState, recoverBook } from "../state/store.ts";
import type { AppResult } from "./settings.ts";

export interface BookSummary {
  id: string;
  title: string;
  language: string;
  genre: string | null;
  mode: BookConfig["mode"];
  lengthUnit: LengthUnit;
  target: BookConfig["target"];
  /** Committed chapters. */
  chapters: number;
  /** A chapter whose run was started but not committed (e.g. waiting for review). */
  unfinished: number | null;
  /** An import that stopped halfway: its chapter range, or null. */
  importing: { first: number; last: number } | null;
}

export interface ChapterSummary {
  number: number;
  /** The first line of the chapter, without Markdown heading marks. */
  title: string;
  length: number;
}

export interface BookDetail extends BookSummary {
  chapterList: ChapterSummary[];
  /** Bible files, relative to the bible folder, with forward slashes. */
  bible: string[];
}

export const newBookSchema = z.strictObject({
  title: z.string().min(1),
  language: z.string().min(1),
  genre: z.string().nullable(),
  mode: z.enum(BOOK_MODES),
  /** A short description of the story; when given, the architect drafts the bible from it. */
  brief: z.string().nullable(),
});
export type NewBookInput = z.output<typeof newBookSchema>;

export interface NewBookResult {
  book: BookSummary;
  /** Notes about the architect run (what it wrote, or why it failed). */
  notes: string[];
}

/** One line of progress, already in the UI language. */
export interface ProgressLine {
  event: ProgressEvent;
  text: string | null;
}

/** How a run talks to the window. Mirrors RunUI, but the editor lives in the window. */
export interface AppRunUI {
  progress(line: ProgressLine): void;
  /** The review gate, with the chapter text so the author can read it there. */
  gate(view: GateView, draft: string): Promise<GateDecision>;
  /** Shows the draft for editing; resolves once the author saved or gave up. */
  edit(draft: { file: string; text: string }): Promise<{ text: string } | null>;
}

export const runOptionsSchema = z.strictObject({
  note: z.string().nullable(),
  restart: z.boolean(),
});
export type WriteOptions = z.output<typeof runOptionsSchema>;

export interface WriteResult {
  chapter: number;
  status: RunResult["status"];
  /** What happened, in the UI language. */
  message: string;
}

/** Copilot mode: the author's draft of the next chapter. */
export interface TextDocument {
  text: string;
  /** null means the file has not been created yet. */
  version: string | null;
}

const saveDocumentSchema = z.strictObject({
  text: z.string(),
  expectedVersion: z.string().nullable(),
});
const saveDraftSchema = saveDocumentSchema.extend({ chapter: z.int().positive() });
export type SaveDocument = z.output<typeof saveDocumentSchema>;
export type SaveDraft = z.output<typeof saveDraftSchema>;
export type SavedDocument = { version: string };

export interface DraftView extends TextDocument {
  chapter: number;
  /** Relative to the book folder, e.g. "drafts/0003.md". */
  file: string;
  /** "" when the file does not exist yet. */
  text: string;
}

type Project = { root: string; config: StoryloomConfig };

async function project(root: string): Promise<AppResult<Project>> {
  const loaded = await loadConfig(root);
  if (loaded.ok) return { ok: true, value: { root, config: loaded.config } };
  return {
    ok: false,
    error: [
      t("cli.doctor.configInvalid", { count: loaded.issues.length }),
      ...loaded.issues.map((issue) => formatConfigIssue(issue, loaded.file)),
    ],
  };
}

async function book(root: string, id: string): Promise<AppResult<LoadedBook>> {
  const lookup = await resolveBook(root, id);
  return lookup.ok
    ? { ok: true, value: { paths: lookup.paths, book: lookup.book } }
    : { ok: false, error: [t(lookup.messageKey, lookup.vars)] };
}

function errorLines(error: unknown): string[] {
  if (error instanceof LLMError)
    return [
      t(`llm.error.${error.kind}`, { provider: error.provider ?? "?", detail: error.message }),
    ];
  return (
    describeKnownError(error) ?? [
      t("cli.error.unexpected", {
        message: error instanceof Error ? error.message : String(error),
      }),
    ]
  );
}

async function guard<T>(work: () => Promise<AppResult<T>>): Promise<AppResult<T>> {
  try {
    return await work();
  } catch (error) {
    return { ok: false, error: errorLines(error) };
  }
}

async function summarize({ paths, book: config }: LoadedBook): Promise<BookSummary> {
  const state = await loadState(paths.state);
  const next = state.lastChapter + 1;
  return {
    id: paths.id,
    title: config.title,
    language: config.language,
    genre: config.genre,
    mode: config.mode,
    lengthUnit: resolveLengthUnit(config.language, config.lengthUnit),
    target: config.target,
    chapters: state.lastChapter,
    unfinished: (await pathExists(runDir(paths, next))) ? next : null,
    importing: await pendingImport(paths).then((m) =>
      m ? { first: m.first, last: m.last } : null,
    ),
  };
}

/** Every book in the project; books that fail to load are left out. */
export async function listBookSummaries(root: string): Promise<AppResult<BookSummary[]>> {
  return guard(async () => {
    const books: BookSummary[] = [];
    for (const id of await listBooks(root)) {
      const loaded = await book(root, id);
      if (loaded.ok) books.push(await summarize(loaded.value));
    }
    return { ok: true, value: books };
  });
}

export async function readBook(root: string, id: string): Promise<AppResult<BookDetail>> {
  return guard(async () => {
    const loaded = await book(root, id);
    if (!loaded.ok) return loaded;
    const summary = await summarize(loaded.value);
    const { paths } = loaded.value;
    const chapterList: ChapterSummary[] = [];
    const numbers = (await listFileNames(paths.chapters))
      .map(parseChapterName)
      .filter((n): n is number => n !== undefined)
      .sort((a, b) => a - b);
    for (const number of numbers) {
      const text = await readTextFile(chapterFile(paths, number));
      chapterList.push({
        number,
        title: firstLine(text),
        length: countLength(text, summary.lengthUnit, summary.language),
      });
    }
    const bible = (await listFilesRecursive(paths.bible))
      .map((file) => file.split(path.sep).join("/"))
      .filter((file) => file.endsWith(".md"))
      .sort();
    return { ok: true, value: { ...summary, chapterList, bible } };
  });
}

function firstLine(text: string): string {
  const line = text.split(/\r?\n/u).find((l) => l.trim() !== "") ?? "";
  return line.replace(/^#+\s*/u, "").trim();
}

export async function readChapter(
  root: string,
  id: string,
  chapter: number,
): Promise<AppResult<string>> {
  return guard(async () => {
    const loaded = await book(root, id);
    if (!loaded.ok) return loaded;
    const text = await readTextFileIfExists(chapterFile(loaded.value.paths, chapter));
    return text === undefined
      ? { ok: false, error: [t("app.books.noChapter", { chapter })] }
      : { ok: true, value: text };
  });
}

/** A bible file inside the book's bible folder, or undefined for any other path. */
export function bibleFile(bibleDir: string, relative: string): string | undefined {
  if (!relative.endsWith(".md") || relative.includes("\0")) return undefined;
  const file = path.resolve(bibleDir, relative);
  const inside = path.relative(bibleDir, file);
  return inside === "" || inside.startsWith("..") || path.isAbsolute(inside) ? undefined : file;
}

export async function readBibleFile(
  root: string,
  id: string,
  relative: string,
): Promise<AppResult<TextDocument>> {
  return guard(async () => {
    const loaded = await book(root, id);
    if (!loaded.ok) return loaded;
    const file = bibleFile(loaded.value.paths.bible, relative);
    const text = file === undefined ? undefined : await readTextFileIfExists(file);
    return text === undefined
      ? { ok: false, error: [t("app.books.noBibleFile", { file: relative })] }
      : { ok: true, value: { text, version: contentHash(text) } };
  });
}

/** The bible belongs to the author, so the app may save it as they typed it. */
export async function saveBibleFile(
  root: string,
  id: string,
  relative: string,
  input: unknown,
): Promise<AppResult<SavedDocument>> {
  const parsed = saveDocumentSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: [t("app.error.badRequest")] };
  return guard(async () => {
    const loaded = await book(root, id);
    if (!loaded.ok) return loaded;
    const file = bibleFile(loaded.value.paths.bible, relative);
    if (file === undefined || !(await pathExists(file)))
      return { ok: false, error: [t("app.books.noBibleFile", { file: relative })] };
    return withLock(loaded.value.paths.lock, () => saveDocument(file, parsed.data));
  });
}

/** Copilot mode: the draft of the next chapter, written by the author. */
export async function readDraft(root: string, id: string): Promise<AppResult<DraftView>> {
  return guard(async () => {
    const loaded = await book(root, id);
    if (!loaded.ok) return loaded;
    const { paths } = loaded.value;
    const chapter = (await loadState(paths.state)).lastChapter + 1;
    const file = draftFile(paths, chapter);
    const text = await readTextFileIfExists(file);
    return {
      ok: true,
      value: {
        chapter,
        file: path.relative(paths.dir, file).split(path.sep).join("/"),
        text: text ?? "",
        version: contentHash(text),
      },
    };
  });
}

/** The draft is the author's own text, so it is saved as typed. */
export async function saveDraft(
  root: string,
  id: string,
  input: unknown,
): Promise<AppResult<SavedDocument>> {
  const parsed = saveDraftSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: [t("app.error.badRequest")] };
  return guard(async () => {
    const loaded = await book(root, id);
    if (!loaded.ok) return loaded;
    const { paths } = loaded.value;
    return withLock(paths.lock, async () => {
      await recoverBook(paths);
      if ((await loadState(paths.state)).lastChapter + 1 !== parsed.data.chapter)
        return { ok: false, error: [t("app.edit.conflict")] };
      return saveDocument(draftFile(paths, parsed.data.chapter), parsed.data);
    });
  });
}

/** The caller holds the book lock across comparison and atomic replacement. */
async function saveDocument(file: string, input: SaveDocument): Promise<AppResult<SavedDocument>> {
  if (contentHash(await readTextFileIfExists(file)) !== input.expectedVersion)
    return { ok: false, error: [t("app.edit.conflict")] };
  const text = input.text.normalize("NFC");
  await writeFileAtomic(file, text);
  return { ok: true, value: { version: contentHash(text)! } };
}

export interface StyleView {
  /** Where the old guide went (relative to the book folder), or null. */
  previous: string | null;
  cut: boolean;
}

/** The stylist drafts bible/style.md from a sample of the author's writing. */
export async function analyzeBookStyle(
  root: string,
  id: string,
  sample: string,
  maxCharacters = 20_000,
): Promise<AppResult<StyleView>> {
  return guard(async () => {
    const loadedProject = await project(root);
    if (!loadedProject.ok) return loadedProject;
    const loaded = await book(root, id);
    if (!loaded.ok) return loaded;
    if (sample.trim() === "") return { ok: false, error: [t("app.error.badRequest")] };
    const context = { ...loadedProject.value, ...loaded.value };
    const llmFor = await createLLMFactory(context, true);
    const result = await analyzeStyle({ ...context, llm: llmFor(0), sample, maxCharacters });
    const { dir } = loaded.value.paths;
    return {
      ok: true,
      value: {
        previous: result.previous === null ? null : path.relative(dir, result.previous),
        cut: result.cut,
      },
    };
  });
}

export async function newBook(root: string, input: unknown): Promise<AppResult<NewBookResult>> {
  const parsed = newBookSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: [t("app.error.badRequest")] };
  const options = parsed.data;
  return guard(async () => {
    const loadedProject = await project(root);
    if (!loadedProject.ok) return loadedProject;
    const created = await createBook(root, {
      title: options.title,
      language: options.language,
      genre: options.genre,
      mode: options.mode,
    });
    const notes: string[] = [];
    const brief = options.brief?.trim() ?? "";
    if (brief !== "") {
      try {
        const llmFor = await createLLMFactory(
          { ...loadedProject.value, paths: created.paths },
          true,
        );
        const result = await runArchitect({
          root,
          config: loadedProject.value.config,
          paths: created.paths,
          book: created.book,
          llm: llmFor(0),
          brief,
        });
        notes.push(t("cli.book.architect", { count: result.files.length }));
        if (result.state.ok)
          notes.push(t("cli.book.architectState", { count: result.state.state.characters.length }));
        else
          notes.push(
            t("cli.book.architectStateFailed"),
            ...result.state.issues.map(formatStateIssue),
          );
      } catch (error) {
        notes.push(t("cli.book.architectFailed", { reason: errorLines(error).join(" ") }));
      }
    }
    return {
      ok: true,
      value: { book: await summarize({ paths: created.paths, book: created.book }), notes },
    };
  });
}

/** Writes (or resumes) the book's next chapter, through the review gate in assisted mode. */
export async function writeNextChapter(
  root: string,
  id: string,
  input: unknown,
  ui: AppRunUI,
): Promise<AppResult<WriteResult>> {
  const parsed = runOptionsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: [t("app.error.badRequest")] };
  const options = parsed.data;
  return guard(async () => {
    const loadedProject = await project(root);
    if (!loadedProject.ok) return loadedProject;
    const loaded = await book(root, id);
    if (!loaded.ok) return loaded;

    const setup = await runSetup({ ...loadedProject.value, ...loaded.value }, ui);
    const result = await runNextChapter(setup, {
      ...(options.note?.trim() ? { note: options.note.trim() } : {}),
      ...(options.restart ? { restart: true } : {}),
    });
    return { ok: true, value: describeResult(result) };
  });
}

/** What a run needs, talking to the window through `ui`. */
async function runSetup(context: Project & LoadedBook, ui: AppRunUI): Promise<RunSetup> {
  const progress = (event: ProgressEvent) =>
    ui.progress({ event, text: describeProgress(event) ?? null });
  const warn = (messageKey: string, vars: Readonly<Record<string, string | number>>) =>
    progress({ type: "warning", messageKey, vars });
  return {
    ...context,
    registry: await createRegistry(context.root, context.config, warn),
    llmFor: await createLLMFactory(context, true, warn),
    ui: {
      progress,
      gate: async (view) => ui.gate(view, (await readTextFileIfExists(view.draftFile)) ?? ""),
      async edit(file) {
        const original = await readTextFile(file);
        const edited = await ui.edit({ file, text: original });
        if (edited === null) return 1;
        if ((await readTextFile(file)) !== original) {
          const recovery = `${file}.author-${randomUUID()}.md`;
          await writeFileAtomic(recovery, edited.text.normalize("NFC"));
          throw new Error(t("app.edit.conflictSaved", { file: recovery }));
        }
        await writeFileAtomic(file, edited.text.normalize("NFC"));
        return 0;
      },
    },
  };
}

export const exportRequestSchema = z.strictObject({
  format: z.enum(EXPORT_FORMATS),
  /** Where to save (from the save dialog). */
  out: z.string().min(1),
});

/** Saves the committed chapters as one md, txt or epub file. */
export async function exportBookFile(
  root: string,
  id: string,
  input: unknown,
): Promise<AppResult<ExportResult>> {
  const parsed = exportRequestSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: [t("app.error.badRequest")] };
  return guard(async () => {
    const loaded = await book(root, id);
    if (!loaded.ok) return loaded;
    const { paths, book: config } = loaded.value;
    const result = await exportToFile(root, paths, config, {
      format: parsed.data.format,
      from: null,
      to: null,
      out: parsed.data.out,
    });
    return { ok: true, value: result };
  });
}

export interface ImportPreviewView {
  firstChapter: number;
  chapters: { heading: string | null; length: number }[];
  skipped: number;
  empty: number;
}

/** How a manuscript would be split, before anything is written. */
export async function previewBookImport(
  root: string,
  id: string,
  text: string,
  split: string | null,
): Promise<AppResult<ImportPreviewView>> {
  return guard(async () => {
    const loaded = await book(root, id);
    if (!loaded.ok) return loaded;
    const { paths, book: config } = loaded.value;
    const preview = await previewImport(root, paths, config, text, split);
    return {
      ok: true,
      value: {
        firstChapter: preview.firstChapter,
        chapters: preview.chapters.map((c, i) => ({
          heading: c.heading,
          length: preview.lengths[i] ?? 0,
        })),
        skipped: preview.skipped,
        empty: preview.empty,
      },
    };
  });
}

/**
 * Imports a manuscript: stages it (when `staged` is given) and rebuilds the state chapter by
 * chapter. With `staged` null it continues the import in progress.
 */
export async function importIntoBook(
  root: string,
  id: string,
  staged: { source: string; text: string; split: string | null } | null,
  ui: AppRunUI,
): Promise<AppResult<WriteResult>> {
  return guard(async () => {
    const loadedProject = await project(root);
    if (!loadedProject.ok) return loadedProject;
    const loaded = await book(root, id);
    if (!loaded.ok) return loaded;
    const { paths, book: config } = loaded.value;
    if (staged !== null) {
      const preview = await previewImport(root, paths, config, staged.text, staged.split);
      await stageImport(paths, staged.source, preview);
    }
    const setup = await runSetup({ ...loadedProject.value, ...loaded.value }, ui);
    const outcome = await runImport(setup, ({ chapter, first, last }) =>
      ui.progress({
        event: { type: "chapter", chapter, resumed: false },
        text: t("cli.import.chapter", { chapter, done: chapter - first, total: last - first + 1 }),
      }),
    );
    const { first, last } = outcome.manifest;
    if (outcome.done)
      return {
        ok: true,
        value: {
          chapter: last,
          status: "committed",
          message: t("cli.import.done", { count: last - first + 1, last }),
        },
      };
    const stopped = outcome.results.at(-1);
    return {
      ok: true,
      value: stopped
        ? {
            ...describeResult(stopped),
            message: `${describeResult(stopped).message} ${t("app.import.resume")}`,
          }
        : { chapter: first, status: "failed", message: t("app.import.resume") },
    };
  });
}

function describeResult(result: RunResult): WriteResult {
  const { chapter, status } = result;
  const error = result.error ? t(result.error.messageKey, result.error.vars) : "";
  const message =
    status === "committed"
      ? t("app.write.committed", { chapter })
      : status === "awaiting-approval"
        ? t("app.write.paused", { chapter })
        : status === "awaiting-author"
          ? t("app.write.awaitingAuthor", { chapter })
          : status === "failed"
            ? t("app.write.failed", { chapter, message: error })
            : t("cli.write.noCommit", { chapter });
  return { chapter, status, message };
}
