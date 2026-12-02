import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import {
  appendFile,
  copyFile,
  cp,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** Windows can briefly lock a file (antivirus, indexer); these errors are worth a retry. */
const TRANSIENT_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const RENAME_RETRIES = 5;

export function hasErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

/** Reads a UTF-8 text file and drops a leading byte-order mark (common on Windows). */
export async function readTextFile(file: string): Promise<string> {
  const text = await readFile(file, "utf8");
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export async function readTextFileIfExists(file: string): Promise<string | undefined> {
  try {
    return await readTextFile(file);
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return undefined;
    throw error;
  }
}

export async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return false;
    throw error;
  }
}

/** Identity of a directory generation, for detecting a concurrent whole-folder swap. */
export async function directoryVersion(dir: string): Promise<string | undefined> {
  try {
    const info = await stat(dir);
    return `${info.dev}:${info.ino}:${info.mtimeMs}`;
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return undefined;
    throw error;
  }
}

/** Creates a directory and its parents. Returns true if anything was created. */
export async function ensureDir(dir: string): Promise<boolean> {
  return (await mkdir(dir, { recursive: true })) !== undefined;
}

/** Walks up from `startDir` and returns the first directory that contains `fileName`. */
export async function findUp(startDir: string, fileName: string): Promise<string | undefined> {
  let dir = path.resolve(startDir);
  for (;;) {
    if (await pathExists(path.join(dir, fileName))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** Lists the names of the files directly inside `dir`, sorted. A missing folder gives []. */
export async function listFileNames(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return [];
    throw error;
  }
}

/** Lists every file under `dir`, as sorted paths relative to `dir`. */
export async function listFilesRecursive(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .sort();
}

/**
 * Writes a file so readers see either the old content or the new content, never half of it:
 * write a temp file in the same folder, flush it to disk, then rename it over the target.
 */
export async function writeFileAtomic(file: string, data: string | Uint8Array): Promise<void> {
  await ensureDir(path.dirname(file));
  const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    const handle = await open(temp, "wx");
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await renameWithRetry(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/** Appends text to a file, creating it and its folder when missing. */
export async function appendTextFile(file: string, text: string): Promise<void> {
  await ensureDir(path.dirname(file));
  await appendFile(file, text, "utf8");
}

/** Copies `from` to `to` unless `to` already exists. Returns true if the file was copied. */
export async function copyFileIfMissing(from: string, to: string): Promise<boolean> {
  await ensureDir(path.dirname(to));
  try {
    await copyFile(from, to, constants.COPYFILE_EXCL);
    return true;
  } catch (error) {
    if (hasErrorCode(error, "EEXIST")) return false;
    throw error;
  }
}

/** Writes a file directly. Use only inside a private staging folder; elsewhere use writeFileAtomic. */
export async function writeTextFile(file: string, text: string): Promise<void> {
  await ensureDir(path.dirname(file));
  await writeFile(file, text, "utf8");
}

/** Lists the names of the folders directly inside `dir`, sorted. A missing folder gives []. */
export async function listDirNames(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return [];
    throw error;
  }
}

/** Copies a folder and everything in it. */
export async function copyDirectory(from: string, to: string): Promise<void> {
  await cp(from, to, { recursive: true, errorOnExist: false, force: true });
}

/** Moves a file or folder, creating the destination's parent folder. */
export async function movePath(from: string, to: string): Promise<void> {
  await ensureDir(path.dirname(to));
  await renameWithRetry(from, to);
}

/** Deletes a temporary folder this program created (staging and backup folders only). */
export async function removeTempDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

export async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const transient = [...TRANSIENT_CODES].some((code) => hasErrorCode(error, code));
      if (!transient || attempt >= RENAME_RETRIES) throw error;
      await sleep(20 * 2 ** attempt);
    }
  }
}
