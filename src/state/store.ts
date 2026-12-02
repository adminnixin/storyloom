/**
 * Loading and saving state, snapshots, commits and rollback. All writes go through src/io/
 * and replace whole folders atomically.
 */
import { randomBytes } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import {
  chapterFile,
  chapterNumberName,
  parseChapterName,
  snapshotDir,
  type BookPaths,
} from "../book/paths.ts";
import type { CustomTypeConfig } from "../config/schema.ts";
import { t } from "../i18n/index.ts";
import { recoverDirectory, replaceDirectory } from "../io/atomic.ts";
import {
  copyDirectory,
  directoryVersion,
  ensureDir,
  listDirNames,
  listFileNames,
  movePath,
  pathExists,
  readTextFileIfExists,
  removeTempDir,
  writeTextFile,
} from "../io/fs.ts";
import { applyMoves, recoverMoves } from "../io/journal.ts";
import { assertLockHeld, withLock } from "../io/lock.ts";
import { applyDelta, type ApplyResult } from "./apply.ts";
import type { StateDelta } from "./delta.ts";
import { validateState } from "./integrity.ts";
import { hasErrors } from "./issues.ts";
import { renderProjections } from "./projections.ts";
import {
  emptyState,
  STATE_FILES,
  STATE_PARTS,
  stateFromFiles,
  stateToFiles,
  type StatePart,
  type StoryState,
} from "./schema.ts";
import { applySummaries, type StagedSummaries } from "./summaries.ts";

/** A state file that is not valid JSON or does not match its schema. */
export class StateFileError extends Error {
  readonly file: string;
  /** Problems in the UI language, one per line. */
  readonly lines: string[];

  constructor(file: string, lines: string[]) {
    super(`${file}: ${lines.join("; ")}`);
    this.name = "StateFileError";
    this.file = file;
    this.lines = lines;
  }
}

export interface StateOptions {
  requireEvidence?: boolean;
  /** The book's language, for sorting names in the projections and comparing ids. */
  language: string;
  customTypes?: Readonly<Record<string, CustomTypeConfig>>;
}

/** Reads a state folder (or a snapshot folder). Missing files count as empty parts. */
export async function loadState(dir: string): Promise<StoryState> {
  const before = await directoryVersion(dir);
  const texts = await Promise.all(
    STATE_PARTS.map((part) => readTextFileIfExists(path.join(dir, STATE_FILES[part].file))),
  );
  const interrupted =
    before === undefined &&
    (await listDirNames(path.dirname(dir))).some(
      (name) =>
        name.startsWith(`${path.basename(dir)}.old-`) ||
        name.startsWith(`${path.basename(dir)}.staging-`) ||
        name.startsWith(`${path.basename(dir)}.replaced-`) ||
        name.startsWith(`${path.basename(dir)}.commit-`),
    );
  if (interrupted || (await directoryVersion(dir)) !== before)
    throw new StateFileError(dir, [t("state.error.unavailable")]);
  const empty = stateToFiles(emptyState());
  const parsed: Partial<Record<StatePart, unknown>> = {};
  for (const [index, part] of STATE_PARTS.entries()) {
    const { file, schema } = STATE_FILES[part];
    const full = path.join(dir, file);
    const text = texts[index];
    if (text === undefined) {
      parsed[part] = empty[part];
      continue;
    }
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch (error) {
      throw new StateFileError(full, [
        t("state.error.json", { detail: error instanceof Error ? error.message : String(error) }),
      ]);
    }
    const result = (schema as z.ZodType).safeParse(data);
    if (!result.success)
      throw new StateFileError(
        full,
        result.error.issues.map((issue) =>
          t("state.error.schema", {
            path: issue.path.map(String).join(".") || "$",
            detail: issue.message,
          }),
        ),
      );
    parsed[part] = result.data;
  }
  return stateFromFiles(parsed as Parameters<typeof stateFromFiles>[0]);
}

/** Writes the state files and their Markdown projections, replacing the folder at once. */
export async function saveState(
  dir: string,
  state: StoryState,
  options: StateOptions,
): Promise<void> {
  assertValidState(dir, state, options);
  await replaceDirectory(dir, (staging) => writeStateFiles(staging, state, options));
}

function assertValidState(dir: string, state: StoryState, options: StateOptions): void {
  const issues = validateState(state, options.customTypes);
  if (hasErrors(issues))
    throw new StateFileError(
      dir,
      issues.map((issue) => t(issue.messageKey, issue.vars)),
    );
}

/** Writes the state files and projections into an empty folder. */
async function writeStateFiles(
  dir: string,
  state: StoryState,
  options: StateOptions,
): Promise<void> {
  const files = stateToFiles(state);
  for (const part of STATE_PARTS)
    await writeTextFile(
      path.join(dir, STATE_FILES[part].file),
      `${JSON.stringify(files[part], null, 2)}\n`,
    );
  for (const [name, text] of Object.entries(renderProjections(state, options.language)))
    await writeTextFile(path.join(dir, name), text);
}

const COMMIT_JOURNAL = ".commit.json";

/**
 * Commits a chapter: its text and the state after its delta land together. The caller must
 * hold the book lock. Steps: validate, snapshot the old state, stage the chapter file and
 * the new state folder, then move both into place through a journal (see io/journal.ts).
 */
export async function commitChapter(
  paths: BookPaths,
  chapter: { number: number; text: string; delta: StateDelta; summaries?: StagedSummaries },
  options: StateOptions,
): Promise<ApplyResult> {
  await recoverBook(paths);
  const current = await loadState(paths.state);
  if (chapter.number !== chapter.delta.chapter)
    return {
      ok: false,
      state: current,
      issues: [
        {
          severity: "error",
          messageKey: "state.issue.chapterOrder",
          vars: {
            chapter: chapter.delta.chapter,
            last: current.lastChapter,
            expected: chapter.number,
          },
        },
      ],
    };
  const applied = applyDelta(current, chapter.delta, {
    ...options,
    ...(options.requireEvidence ? { evidenceText: chapter.text } : {}),
  });
  if (!applied.ok) return applied;
  const result = chapter.summaries
    ? { ...applied, state: applySummaries(applied.state, chapter.number, chapter.summaries) }
    : applied;

  const issues = validateState(result.state, options.customTypes);
  if (hasErrors(issues))
    return { ok: false, state: current, issues: [...result.issues, ...issues] };

  await createSnapshot(paths, chapter.number);
  const suffix = randomBytes(4).toString("hex");
  const stagedState = `${paths.state}.commit-${suffix}`;
  const target = chapterFile(paths, chapter.number);
  const stagedChapter = `${target}.commit-${suffix}`;
  await ensureDir(stagedState);
  await writeStateFiles(stagedState, result.state, options);
  await writeTextFile(
    stagedChapter,
    chapter.text.endsWith("\n") ? chapter.text : `${chapter.text}\n`,
  );
  await applyMoves(path.join(paths.dir, COMMIT_JOURNAL), [
    { from: stagedChapter, to: target },
    { from: stagedState, to: paths.state },
  ]);
  return result;
}

/**
 * Repairs a book after a crash: finishes an interrupted commit, undoes an interrupted
 * folder swap, and removes staging leftovers. The caller must hold the book lock.
 */
export async function recoverBook(paths: BookPaths): Promise<void> {
  assertLockHeld(paths.lock);
  await recoverMoves(path.join(paths.dir, COMMIT_JOURNAL));
  await recoverDirectory(paths.state);
  const parent = path.dirname(paths.state);
  for (const name of await listDirNames(parent))
    if (name.startsWith(`${path.basename(paths.state)}.commit-`))
      await removeTempDir(path.join(parent, name));
  for (const name of await listFileNames(paths.chapters))
    if (name.includes(".commit-")) await removeTempDir(path.join(paths.chapters, name));
}

/** Saves the current state as the snapshot taken before `chapter` is committed. */
export async function createSnapshot(paths: BookPaths, chapter: number): Promise<void> {
  const files = stateToFiles(await loadState(paths.state));
  await replaceDirectory(snapshotDir(paths, chapter), async (staging) => {
    for (const part of STATE_PARTS)
      await writeTextFile(
        path.join(staging, STATE_FILES[part].file),
        `${JSON.stringify(files[part], null, 2)}\n`,
      );
  });
}

export async function listSnapshots(paths: BookPaths): Promise<number[]> {
  return chapterNumbers(await listDirNames(paths.snapshots));
}

/**
 * Applies a delta under the book lock: validate, snapshot the current state, then save.
 * Nothing is written when the delta has errors.
 */
export function commitDelta(
  paths: BookPaths,
  delta: StateDelta,
  options: StateOptions,
): Promise<ApplyResult> {
  return withLock(paths.lock, async () => {
    await recoverBook(paths);
    const current = await loadState(paths.state);
    const result = applyDelta(current, delta, options);
    if (!result.ok) return result;
    await createSnapshot(paths, delta.chapter);
    await saveState(paths.state, result.state, options);
    return result;
  });
}

export interface RollbackPlan {
  chapter: number;
  /** The last chapter in the state before the rollback. */
  lastChapter: number;
  chapters: number[];
  runs: number[];
  snapshots: number[];
}

/** The snapshot to restore is missing. */
export class RollbackError extends Error {
  readonly chapter: number;

  constructor(chapter: number) {
    super(`no snapshot for chapter ${chapter}`);
    this.name = "RollbackError";
    this.chapter = chapter;
  }
}

/** What `rollback(n)` would do, without changing anything. */
export async function planRollback(paths: BookPaths, chapter: number): Promise<RollbackPlan> {
  if (!(await pathExists(snapshotDir(paths, chapter)))) throw new RollbackError(chapter);
  const atOrAfter = (numbers: number[]) => numbers.filter((n) => n >= chapter);
  const state = await loadState(paths.state);
  return {
    chapter,
    lastChapter: state.lastChapter,
    chapters: atOrAfter(chapterNumbers(await listFileNames(paths.chapters))),
    runs: atOrAfter(chapterNumbers(await listDirNames(paths.runs))),
    snapshots: atOrAfter(await listSnapshots(paths)),
  };
}

/**
 * Restores the state from before chapter `chapter` and removes chapters ≥ `chapter`.
 * Nothing is deleted: the current state and every removed chapter, run and snapshot are
 * moved to `.trash/rollback-<time>/`. The snapshot being restored is moved last, so an
 * interrupted rollback can simply be run again.
 */
export function rollback(
  paths: BookPaths,
  chapter: number,
  options: StateOptions,
  now: Date = new Date(),
): Promise<{ plan: RollbackPlan; trashDir: string }> {
  return withLock(paths.lock, async () => {
    await recoverBook(paths);
    const plan = await planRollback(paths, chapter);
    const restored = await loadState(snapshotDir(paths, chapter));
    const trashDir = path.join(
      paths.trash,
      `rollback-${timestamp(now)}-from-${chapterNumberName(chapter)}`,
    );

    await copyDirectory(paths.state, path.join(trashDir, "state"));
    for (const n of plan.chapters)
      await movePath(
        path.join(paths.chapters, `${chapterNumberName(n)}.md`),
        path.join(trashDir, "chapters", `${chapterNumberName(n)}.md`),
      );
    for (const n of plan.runs)
      await movePath(
        path.join(paths.runs, chapterNumberName(n)),
        path.join(trashDir, "runs", chapterNumberName(n)),
      );
    await saveState(paths.state, restored, options);
    for (const n of plan.snapshots)
      await movePath(snapshotDir(paths, n), path.join(trashDir, "snapshots", chapterNumberName(n)));
    return { plan, trashDir };
  });
}

/**
 * Replaces the state after a manual edit. The old state goes to `.trash/edit-<time>/` first.
 */
export function replaceState(
  paths: BookPaths,
  state: StoryState,
  options: StateOptions,
  now: Date = new Date(),
): Promise<string> {
  return withLock(paths.lock, async () => {
    assertValidState(paths.state, state, options);
    await recoverBook(paths);
    const trashDir = path.join(paths.trash, `edit-${timestamp(now)}`);
    await copyDirectory(paths.state, path.join(trashDir, "state"));
    await saveState(paths.state, state, options);
    return trashDir;
  });
}

function chapterNumbers(names: readonly string[]): number[] {
  return names
    .map(parseChapterName)
    .filter((n): n is number => n !== undefined)
    .sort((a, b) => a - b);
}

/** A time that is safe in file names on every system ("2026-10-19T03-07-38Z"). */
function timestamp(date: Date): string {
  return date
    .toISOString()
    .replace(/\.\d+Z$/u, "Z")
    .replaceAll(":", "-");
}
