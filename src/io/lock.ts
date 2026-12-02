import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { open, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { ensureDir, hasErrorCode, readTextFileIfExists } from "./fs.ts";

const lockInfoSchema = z.object({
  pid: z.int().positive(),
  host: z.string(),
  since: z.string(),
  token: z.string().optional(),
});
export type LockInfo = z.output<typeof lockInfoSchema>;
const heldLocks = new AsyncLocalStorage<ReadonlyMap<string, { active: boolean }>>();

/** Recovery must run in the async scope of the writer that owns this exact book lock. */
export function assertLockHeld(file: string): void {
  if (heldLocks.getStore()?.get(path.resolve(file))?.active !== true)
    throw new LockError(file, undefined);
}

/** Another writer holds the lock. */
export class LockError extends Error {
  readonly file: string;
  readonly holder: LockInfo | undefined;

  constructor(file: string, holder: LockInfo | undefined) {
    super(`${file} is locked${holder ? ` by process ${holder.pid} on ${holder.host}` : ""}`);
    this.name = "LockError";
    this.file = file;
    this.holder = holder;
  }
}

/**
 * Runs `task` while holding a lock file, so two writers never change a book at once.
 * Only a provably dead local owner is reclaimed; unreadable/remote locks are left alone.
 */
export async function withLock<T>(file: string, task: () => Promise<T>): Promise<T> {
  await ensureDir(path.dirname(file));
  const token = randomUUID();
  await guard(file, async () => {
    const text = await readTextFileIfExists(file);
    if (text !== undefined) {
      const holder = parseLock(text);
      if (!holder || !isDead(holder)) throw new LockError(file, holder);
      // All ownership transitions hold the guard, so the checked owner cannot change.
      await rm(file);
    }
    const handle = await open(file, "wx");
    try {
      await handle.writeFile(
        JSON.stringify({
          pid: process.pid,
          host: os.hostname(),
          since: new Date().toISOString(),
          token,
        }),
      );
      await handle.sync();
    } catch (error) {
      await rm(file, { force: true });
      throw error;
    } finally {
      await handle.close();
    }
  });
  const ownership = { active: true };
  const scope = new Map(heldLocks.getStore());
  scope.set(path.resolve(file), ownership);
  try {
    return await heldLocks.run(scope, task);
  } finally {
    ownership.active = false;
    await guard(file, async () => {
      const text = await readTextFileIfExists(file);
      if (text !== undefined && parseLock(text)?.token === token) await rm(file);
    });
  }
}

/**
 * Serialize metadata publication, stale takeover and release. Never steal this short
 * guard by age: a paused process could still be in the transition. A crash inside it
 * leaves a conservative lock error for manual recovery instead of risking two writers.
 */
async function guard<T>(file: string, task: () => Promise<T>): Promise<T> {
  const guardFile = `${file}.guard`;
  const token = randomUUID();
  let handle;
  for (let attempt = 0; ; attempt++) {
    try {
      handle = await open(guardFile, "wx");
      break;
    } catch (error) {
      if (!hasErrorCode(error, "EEXIST")) throw error;
      if (attempt >= 100) throw new LockError(guardFile, undefined);
      await sleep(10);
    }
  }
  try {
    await handle.writeFile(token);
    return await task();
  } finally {
    await handle.close();
    if ((await readTextFileIfExists(guardFile)) === token) await rm(guardFile);
  }
}

function parseLock(text: string): LockInfo | undefined {
  try {
    const parsed = lockInfoSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function isDead(holder: LockInfo): boolean {
  if (holder.host !== os.hostname()) return false;
  try {
    process.kill(holder.pid, 0);
    return false;
  } catch (error) {
    return hasErrorCode(error, "ESRCH");
  }
}
