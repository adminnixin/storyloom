import { randomBytes } from "node:crypto";
import path from "node:path";
import { ensureDir, listDirNames, pathExists, removeTempDir, renameWithRetry } from "./fs.ts";

const STAGING = ".staging-";
const BACKUP = ".old-";

/**
 * Replaces a whole folder at once. `build` fills a staging folder next to the target;
 * then the old folder is renamed away and the staging folder is renamed into place.
 * A crash leaves either the old folder or the new one, never a half-written mix
 * (`recoverDirectory` puts the old one back if the swap was interrupted).
 */
export async function replaceDirectory(
  target: string,
  build: (staging: string) => Promise<void>,
): Promise<void> {
  const suffix = `${process.pid}-${randomBytes(4).toString("hex")}`;
  const staging = `${target}${STAGING}${suffix}`;
  const backup = `${target}${BACKUP}${suffix}`;

  await ensureDir(staging);
  try {
    await build(staging);
  } catch (error) {
    await removeTempDir(staging);
    throw error;
  }

  const hadTarget = await pathExists(target);
  if (hadTarget) await renameWithRetry(target, backup);
  try {
    await renameWithRetry(staging, target);
  } catch (error) {
    if (hadTarget) await renameWithRetry(backup, target);
    await removeTempDir(staging);
    throw error;
  }
  if (hadTarget) await removeTempDir(backup);
}

/**
 * Repairs an interrupted `replaceDirectory`: if the target is missing but a backup exists,
 * the backup goes back. Leftover staging folders are removed. Returns true if it repaired.
 * The caller must hold the same lock as writers. Never call this from a read operation.
 */
export async function recoverDirectory(target: string): Promise<boolean> {
  const parent = path.dirname(target);
  const base = path.basename(target);
  const siblings = await listDirNames(parent);
  for (const name of siblings.filter((n) => n.startsWith(`${base}${STAGING}`)))
    await removeTempDir(path.join(parent, name));

  if (await pathExists(target)) {
    for (const name of siblings.filter((n) => n.startsWith(`${base}${BACKUP}`)))
      await removeTempDir(path.join(parent, name));
    return false;
  }
  const backup = siblings.find((n) => n.startsWith(`${base}${BACKUP}`));
  if (backup === undefined) return false;
  await renameWithRetry(path.join(parent, backup), target);
  return true;
}

/** Builds a new folder in a staging place and renames it into place; fails if it exists. */
export async function createDirectoryAtomic(
  target: string,
  build: (staging: string) => Promise<void>,
): Promise<void> {
  if (await pathExists(target)) throw new Error(`${target} already exists`);
  const staging = `${target}${STAGING}${process.pid}-${randomBytes(4).toString("hex")}`;
  await ensureDir(staging);
  try {
    await build(staging);
    await renameWithRetry(staging, target);
  } catch (error) {
    await removeTempDir(staging);
    throw error;
  }
}
