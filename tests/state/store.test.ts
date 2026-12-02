import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { bookPaths, chapterFile, runDir, snapshotDir } from "../../src/book/paths.ts";
import { LockError, withLock } from "../../src/io/lock.ts";
import { replaceDirectory } from "../../src/io/atomic.ts";
import { stateDeltaSchema } from "../../src/state/delta.ts";
import { checkIntegrity } from "../../src/state/integrity.ts";
import { renderProjections } from "../../src/state/projections.ts";
import { emptyState } from "../../src/state/schema.ts";
import {
  commitDelta,
  commitChapter,
  listSnapshots,
  loadState,
  planRollback,
  rollback,
  recoverBook,
  RollbackError,
  saveState,
  StateFileError,
} from "../../src/state/store.ts";
import { makeTempDir, useEnglish } from "../helpers.ts";
import { delta, options, setupOperations, setupState, updateCharacter } from "./fixtures.ts";

beforeAll(useEnglish);

async function newBook() {
  const root = await makeTempDir();
  const paths = bookPaths(root, "test-book");
  await saveState(paths.state, emptyState(), options);
  return paths;
}

describe("saving and loading", () => {
  it("requires this book's ownership scope before performing recovery", async () => {
    const paths = await newBook();
    await mkdir(`${paths.state}.staging-active`);
    await expect(recoverBook(paths)).rejects.toBeInstanceOf(LockError);
    await withLock(`${paths.lock}.different`, async () => {
      await expect(recoverBook(paths)).rejects.toBeInstanceOf(LockError);
    });
    expect(await readdir(path.dirname(paths.state))).toContain("state.staging-active");
    await withLock(paths.lock, () => recoverBook(paths));
    expect(await readdir(path.dirname(paths.state))).not.toContain("state.staging-active");
  });
  it("round-trips the state and writes Markdown projections", async () => {
    const paths = await newBook();
    await saveState(paths.state, setupState(), options);

    expect(await loadState(paths.state)).toEqual(setupState());
    expect((await readdir(paths.state)).sort()).toEqual([
      "characters.json",
      "characters.md",
      "facts.json",
      "facts.md",
      "meta.json",
      "summaries.json",
      "summaries.md",
      "threads.json",
      "threads.md",
      "timeline.json",
      "timeline.md",
    ]);
    const characters = await readFile(path.join(paths.state, "characters.md"), "utf8");
    expect(characters).toContain("Edits here are not read back");
    expect(characters).toContain("## 林黛玉 (`林黛玉`)");
    expect(characters).toContain("- Carries: brass key (ch. 0)");
  });

  it("reports a broken state file with its path", async () => {
    const paths = await newBook();
    await writeFile(path.join(paths.state, "threads.json"), "{ nope");
    await expect(loadState(paths.state)).rejects.toBeInstanceOf(StateFileError);
    await writeFile(
      path.join(paths.state, "threads.json"),
      JSON.stringify({ version: 1, threads: [{ id: "x" }] }),
    );
    const error = await loadState(paths.state).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ file: path.join(paths.state, "threads.json") });
    expect((error as StateFileError).lines[0]).toMatch(/^threads\.0\.title: /u);
  });

  it("recovers when a folder swap was interrupted", async () => {
    const paths = await newBook();
    await saveState(paths.state, setupState(), options);
    // Simulate a crash between "rename old away" and "rename new into place".
    await rename(paths.state, `${paths.state}.old-1234-abcd`);
    await mkdir(`${paths.state}.staging-1234-abcd`);

    await expect(loadState(paths.state)).rejects.toBeInstanceOf(StateFileError);
    await withLock(paths.lock, () => recoverBook(paths));
    expect((await loadState(paths.state)).characters).toHaveLength(5);
    expect(await readdir(path.dirname(paths.state))).toEqual(["state"]);
  });

  it("does not delete an active writer's staging directory during a read", async () => {
    const paths = await newBook();
    await withLock(paths.lock, () =>
      replaceDirectory(paths.state, async (staging) => {
        await writeFile(path.join(staging, "marker"), "in progress");
        expect((await loadState(paths.state)).lastChapter).toBe(0);
        expect(await readFile(path.join(staging, "marker"), "utf8")).toBe("in progress");
      }),
    );
  });

  it("rejects invalid full states before replacing existing files", async () => {
    const paths = await newBook();
    const invalid = setupState();
    invalid.characters[0]!.location = "missing";
    await expect(saveState(paths.state, invalid, options)).rejects.toBeInstanceOf(StateFileError);
    expect(await loadState(paths.state)).toEqual(emptyState());
  });
});

describe("commits and snapshots", () => {
  it("rejects empty notes at both the delta schema and commit boundary", async () => {
    const paths = await newBook();
    const invalid = delta(1, [
      { op: "add", type: "note", id: "empty", text: "", subjects: [], evidence: "quote" },
    ]);
    expect(stateDeltaSchema.safeParse(invalid).success).toBe(false);
    expect((await commitDelta(paths, invalid, options)).ok).toBe(false);
    expect((await loadState(paths.state)).lastChapter).toBe(0);
    expect(await listSnapshots(paths)).toEqual([]);
  });

  it("validates summaries and chapter identity before creating commit artifacts", async () => {
    const paths = await newBook();
    await withLock(paths.lock, async () => {
      expect(
        (
          await commitChapter(
            paths,
            {
              number: 1,
              text: "chapter",
              delta: delta(1, []),
              summaries: { chapter: "", arc: null },
            },
            options,
          )
        ).ok,
      ).toBe(false);
      expect(
        (
          await commitChapter(
            paths,
            {
              number: 2,
              text: "chapter",
              delta: delta(1, []),
            },
            options,
          )
        ).ok,
      ).toBe(false);
    });
    expect((await loadState(paths.state)).lastChapter).toBe(0);
    expect(await listSnapshots(paths)).toEqual([]);
    await expect(readFile(chapterFile(paths, 1))).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("snapshots the old state, then saves the new one", async () => {
    const paths = await newBook();
    expect((await commitDelta(paths, delta(0, setupOperations), options)).ok).toBe(true);
    expect(
      (await commitDelta(paths, delta(1, [updateCharacter("mira", { emotion: "brave" })]), options))
        .ok,
    ).toBe(true);

    expect(await listSnapshots(paths)).toEqual([0, 1]);
    expect((await loadState(snapshotDir(paths, 1))).characters[0]?.emotion?.state).toBe("restless");
    expect((await loadState(paths.state)).characters[0]?.emotion?.state).toBe("brave");
  });

  it("writes nothing when the delta has errors", async () => {
    const paths = await newBook();
    const result = await commitDelta(
      paths,
      delta(1, [updateCharacter("ghost", { emotion: "x" })]),
      options,
    );
    expect(result.ok).toBe(false);
    expect(await listSnapshots(paths)).toEqual([]);
    expect((await loadState(paths.state)).lastChapter).toBe(0);
  });

  it("lets only one writer hold a book at a time", async () => {
    const paths = await newBook();
    await withLock(paths.lock, async () => {
      await expect(commitDelta(paths, delta(0, setupOperations), options)).rejects.toBeInstanceOf(
        LockError,
      );
    });
    expect((await commitDelta(paths, delta(0, setupOperations), options)).ok).toBe(true);
  });

  it("takes over a lock left by a process that has ended", async () => {
    const paths = await newBook();
    await writeFile(
      paths.lock,
      JSON.stringify({
        pid: 999_999_999,
        host: (await import("node:os")).hostname(),
        since: new Date().toISOString(),
      }),
    );
    expect((await commitDelta(paths, delta(0, setupOperations), options)).ok).toBe(true);
  });
});

describe("rollback", () => {
  async function bookWithChapters() {
    const paths = await newBook();
    await commitDelta(paths, delta(0, setupOperations), options);
    for (const chapter of [1, 2, 3]) {
      await commitDelta(
        paths,
        delta(chapter, [updateCharacter("mira", { emotion: `mood ${chapter}` })]),
        options,
      );
      await mkdir(paths.chapters, { recursive: true });
      await writeFile(chapterFile(paths, chapter), `Chapter ${chapter}`);
      await mkdir(runDir(paths, chapter), { recursive: true });
      await writeFile(path.join(runDir(paths, chapter), "trace.jsonl"), "");
    }
    return paths;
  }

  it("plans before it changes anything", async () => {
    const paths = await bookWithChapters();
    expect(await planRollback(paths, 2)).toEqual({
      chapter: 2,
      lastChapter: 3,
      chapters: [2, 3],
      runs: [2, 3],
      snapshots: [2, 3],
    });
    await expect(planRollback(paths, 9)).rejects.toBeInstanceOf(RollbackError);
  });

  it("restores the snapshot and moves later chapters to the trash", async () => {
    const paths = await bookWithChapters();
    const { trashDir } = await rollback(paths, 2, options, new Date("2026-10-19T08:30:00Z"));

    const state = await loadState(paths.state);
    expect(state.lastChapter).toBe(1);
    expect(state.characters[0]?.emotion?.state).toBe("mood 1");
    expect(await readdir(paths.chapters)).toEqual(["0001.md"]);
    expect(await listSnapshots(paths)).toEqual([0, 1]);

    expect(trashDir).toBe(path.join(paths.trash, "rollback-2026-10-19T08-30-00Z-from-0002"));
    expect(await readdir(path.join(trashDir, "chapters"))).toEqual(["0002.md", "0003.md"]);
    expect(await readdir(path.join(trashDir, "snapshots"))).toEqual(["0002", "0003"]);
    expect((await loadState(path.join(trashDir, "state"))).lastChapter).toBe(3);
  });
});

describe("integrity checks", () => {
  it("finds nothing wrong with a state built by deltas", () => {
    expect(checkIntegrity(setupState(), options.customTypes)).toEqual([]);
  });

  it("finds broken links and impossible facts in a hand-edited state", () => {
    const state = setupState();
    state.characters[1]!.location = "atlantis";
    state.characters[2]!.inventory.push({ object: "brass-key", since: 0 });
    state.facts.locations[0]!.parent = "lighthouse";
    state.timeline.push({
      id: "later",
      chapter: 5,
      when: null,
      summary: "x",
      participants: ["nobody"],
      location: null,
    });

    expect(
      checkIntegrity(state)
        .map((issue) => issue.messageKey)
        .sort(),
    ).toEqual([
      "state.issue.danglingRef",
      "state.issue.danglingRef",
      "state.issue.futureChapter",
      "state.issue.heldTwice",
      "state.issue.locationCycle",
      "state.issue.locationCycle",
    ]);
  });
});

describe("projections", () => {
  it("say so when there is nothing yet", () => {
    const files = renderProjections(emptyState(), "en");
    expect(Object.keys(files)).toEqual([
      "characters.md",
      "threads.md",
      "timeline.md",
      "facts.md",
      "summaries.md",
    ]);
    for (const text of Object.values(files)) expect(text).toContain("_Nothing yet._");
  });

  it("sort names with the book's language", () => {
    const state = setupState();
    state.characters = state.characters.slice(0, 1);
    for (const name of ["Ñandú", "Nora", "Óscar", "Zoe"])
      state.characters.push({ ...state.characters[0]!, id: name, name });
    const text = renderProjections(state, "es")["characters.md"] ?? "";
    const order = [...text.matchAll(/^## (\S+)/gmu)].map((match) => match[1]);
    expect(order).toEqual(["Mira", "Nora", "Ñandú", "Óscar", "Zoe"]);
  });

  it("show threads by status and the facts", () => {
    const files = renderProjections(setupState(), "en");
    expect(files["threads.md"]).toContain("## open");
    expect(files["threads.md"]).toContain(
      "- **Who wrote the letter?** (`letter`) — introduced in chapter 0, last advanced in chapter 0",
    );
    expect(files["facts.md"]).toContain("- **brass key** (`brass-key`): present, carried by Mira");
    expect(files["facts.md"]).toContain("- **Lighthouse** (`lighthouse`) ⊂ Harbor");
    expect(files["facts.md"]).toContain("- Ships never sail in the fog. (ch. 0)");
  });
});
