/**
 * Moves several staged files and folders into place as one step. A journal file lists the
 * moves before any of them happen; if the process dies halfway, `recoverMoves` finishes
 * them, so a commit is never left half done (for example a chapter without its state).
 */
import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { z } from "zod";
import { pathExists, readTextFileIfExists, renameWithRetry, writeFileAtomic } from "./fs.ts";

const journalSchema = z.object({
  version: z.literal(1),
  moves: z.array(z.object({ from: z.string(), to: z.string(), backup: z.string() })),
});
type Move = z.output<typeof journalSchema>["moves"][number];

export async function applyMoves(
  journalFile: string,
  moves: readonly { from: string; to: string }[],
): Promise<void> {
  const suffix = randomBytes(4).toString("hex");
  const entries: Move[] = moves.map((move) => ({
    ...move,
    backup: `${move.to}.replaced-${suffix}`,
  }));
  await writeFileAtomic(
    journalFile,
    `${JSON.stringify({ version: 1, moves: entries }, null, 2)}\n`,
  );
  await finish(journalFile, entries);
}

/** Completes the moves of an interrupted `applyMoves`. Returns true if there was one. */
export async function recoverMoves(journalFile: string): Promise<boolean> {
  const text = await readTextFileIfExists(journalFile);
  if (text === undefined) return false;
  let entries: Move[];
  try {
    entries = journalSchema.parse(JSON.parse(text)).moves;
  } catch {
    // A journal cut off while it was being written: no move had started yet.
    await rm(journalFile, { force: true });
    return false;
  }
  await finish(journalFile, entries);
  return true;
}

async function finish(journalFile: string, entries: readonly Move[]): Promise<void> {
  for (const entry of entries) {
    if (!(await pathExists(entry.from))) continue; // already moved
    if ((await pathExists(entry.to)) && !(await pathExists(entry.backup)))
      await renameWithRetry(entry.to, entry.backup);
    await renameWithRetry(entry.from, entry.to);
  }
  await rm(journalFile, { force: true });
  for (const entry of entries) await rm(entry.backup, { recursive: true, force: true });
}
