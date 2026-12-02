import path from "node:path";

export const BOOKS_DIR = "books";
const CHAPTER_DIGITS = 4;

/** Where everything of one book lives. */
export interface BookPaths {
  id: string;
  dir: string;
  bookFile: string;
  bible: string;
  state: string;
  chapters: string;
  /** Copilot mode: where the author writes the next chapter. */
  drafts: string;
  runs: string;
  snapshots: string;
  /** Things removed by rollback or replaced by `state edit`, kept so they can be restored. */
  trash: string;
  lock: string;
}

export function bookPaths(projectRoot: string, id: string): BookPaths {
  const dir = path.join(projectRoot, BOOKS_DIR, id);
  return {
    id,
    dir,
    bookFile: path.join(dir, "book.yaml"),
    bible: path.join(dir, "bible"),
    state: path.join(dir, "state"),
    chapters: path.join(dir, "chapters"),
    drafts: path.join(dir, "drafts"),
    runs: path.join(dir, "runs"),
    snapshots: path.join(dir, "snapshots"),
    trash: path.join(dir, ".trash"),
    lock: path.join(dir, ".lock"),
  };
}

/** "0007" for chapter 7. */
export function chapterNumberName(chapter: number): string {
  return String(chapter).padStart(CHAPTER_DIGITS, "0");
}

export function chapterFile(paths: BookPaths, chapter: number): string {
  return path.join(paths.chapters, `${chapterNumberName(chapter)}.md`);
}

/** Copilot mode: the author's draft of a chapter, e.g. drafts/0007.md. */
export function draftFile(paths: BookPaths, chapter: number): string {
  return path.join(paths.drafts, `${chapterNumberName(chapter)}.md`);
}

export function snapshotDir(paths: BookPaths, chapter: number): string {
  return path.join(paths.snapshots, chapterNumberName(chapter));
}

export function runDir(paths: BookPaths, chapter: number): string {
  return path.join(paths.runs, chapterNumberName(chapter));
}

/** The chapter number in "0007" or "0007.md"; undefined for anything else. */
export function parseChapterName(name: string): number | undefined {
  const match = /^(\d+)(?:\.md)?$/u.exec(name);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}
