import { execFile } from "node:child_process";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import { createBook } from "../src/book/create.ts";
import { resolveBook } from "../src/book/find.ts";
import { loadConfig } from "../src/config/load.ts";
import { editState } from "../src/cli/state.ts";
import { initProject } from "../src/cli/init.ts";
import type { BookContext } from "../src/cli/context.ts";
import { packageRoot } from "../src/io/paths.ts";
import { commitDelta, loadState } from "../src/state/store.ts";
import { makeTempDir, trackChildProcess, useEnglish } from "./helpers.ts";
import { delta, options, setupOperations, updateCharacter } from "./state/fixtures.ts";

beforeAll(useEnglish);

async function bookContext(): Promise<BookContext> {
  const root = await makeTempDir();
  await initProject(root);
  await createBook(root, { title: "Harbor", language: "en" });
  const lookup = await resolveBook(root);
  const config = await loadConfig(root);
  if (!lookup.ok || !config.ok) throw new Error("setup failed");
  await commitDelta(lookup.paths, delta(0, setupOperations), options);
  return {
    root,
    config: config.config,
    options: { json: false, yes: false, book: undefined },
    paths: lookup.paths,
    book: lookup.book,
  };
}

/** An "editor" that changes the file with a function, like a person would. */
const editWith = (...changes: ((data: Record<string, unknown>) => void)[]) => {
  const queue = [...changes];
  return async (file: string) => {
    const change = queue.shift();
    if (change) {
      const data = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
      change(data);
      await writeFile(file, JSON.stringify(data));
    }
    return 0;
  };
};
type Characters = { name: string; location: string | null }[];

describe("storyloom state edit", () => {
  it("saves a valid edit and keeps the old state in the trash", async () => {
    const context = await bookContext();
    const report: string[] = [];
    const outcome = await editState(context, {
      edit: editWith((data) => void ((data.characters as Characters)[0]!.name = "Mira Vance")),
      confirm: () => Promise.resolve(false),
      report: (lines) => void report.push(...lines),
      tempDir: await makeTempDir(),
    });

    expect(outcome.status).toBe("saved");
    expect((await loadState(context.paths.state)).characters[0]?.name).toBe("Mira Vance");
    if (outcome.status === "saved")
      expect((await loadState(path.join(outcome.trash, "state"))).characters[0]?.name).toBe("Mira");
    expect(report).toEqual([]);
  });

  it("does nothing when the file was not changed", async () => {
    const context = await bookContext();
    const outcome = await editState(context, {
      edit: editWith(),
      confirm: () => Promise.resolve(false),
      report: () => undefined,
      tempDir: await makeTempDir(),
    });
    expect(outcome.status).toBe("unchanged");
    expect(await readdir(context.paths.dir)).not.toContain(".trash");
  });

  it("refuses a broken edit, and lets the user fix it in the editor", async () => {
    const context = await bookContext();
    const report: string[] = [];
    const answers = [true];
    const outcome = await editState(context, {
      edit: editWith(
        (data) => void ((data.characters as Characters)[0]!.location = "atlantis"),
        (data) => void ((data.characters as Characters)[0]!.location = "lighthouse"),
      ),
      confirm: () => Promise.resolve(answers.shift() ?? false),
      report: (lines) => void report.push(...lines),
      tempDir: await makeTempDir(),
    });

    expect(report[0]).toBe("The edited state has problems:");
    expect(report[1]).toBe(
      '  error: The character "mira" points to an unknown location "atlantis".',
    );
    expect(outcome.status).toBe("saved");
    expect((await loadState(context.paths.state)).characters[0]?.location).toBe("lighthouse");
  });

  it("keeps the edited copy when the user gives up", async () => {
    const context = await bookContext();
    const outcome = await editState(context, {
      edit: async (file) => {
        await writeFile(file, "{ not json");
        return 0;
      },
      confirm: () => Promise.resolve(false),
      report: () => undefined,
      tempDir: await makeTempDir(),
    });
    expect(outcome.status).toBe("invalid");
    expect(await readFile(outcome.file, "utf8")).toBe("{ not json");
    expect((await loadState(context.paths.state)).characters[0]?.name).toBe("Mira");
  });
});

const run = promisify(execFile);
const entry = path.join(packageRoot, "src", "cli", "index.ts");

async function storyloom(args: string[], cwd: string, lang = "en_US.UTF-8") {
  try {
    const execution = run(process.execPath, [entry, ...args], {
      cwd,
      env: { ...process.env, LANG: lang, LC_ALL: "" },
      timeout: 10_000,
      killSignal: "SIGKILL",
    });
    trackChildProcess(execution.child);
    const { stdout, stderr } = await execution;
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string };
    return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr };
  }
}

describe("storyloom book, state, threads and rollback commands", { timeout: 60_000 }, () => {
  it("create a book and show its state", async () => {
    const root = await makeTempDir();
    await storyloom(["init"], root);

    const created = await storyloom(
      ["book", "new", "--title", "灯台守", "--lang", "ja", "--json"],
      root,
    );
    expect(created.code).toBe(0);
    expect(JSON.parse(created.stdout)).toMatchObject({
      ok: true,
      id: "灯台守",
      lengthUnit: "characters",
    });

    const show = await storyloom(["state", "show", "characters", "--json"], root);
    expect(JSON.parse(show.stdout)).toMatchObject({
      ok: true,
      book: "灯台守",
      lastChapter: 0,
      characters: [],
    });

    const threads = await storyloom(["threads", "--open"], root);
    expect(threads.stdout.trim()).toBe("No threads yet.");
  });

  it("explain mistakes in the user's language", async () => {
    const root = await makeTempDir();
    await storyloom(["init"], root);
    const missing = await storyloom(["book", "new", "--lang", "es"], root, "es_ES.UTF-8");
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("--title <title>");

    await storyloom(["book", "new", "--title", "Uno", "--lang", "es"], root);
    await storyloom(["book", "new", "--title", "Dos", "--lang", "es"], root);
    const choose = await storyloom(["state", "show"], root, "zh_CN.UTF-8");
    expect(choose.code).toBe(1);
    expect(choose.stderr).toContain("--book");
    expect(choose.stderr).toContain("dos, uno");

    const noSnapshot = await storyloom(["rollback", "3", "--book", "uno", "--yes"], root);
    expect(noSnapshot.code).toBe(1);
    expect(noSnapshot.stderr).toContain("There is no snapshot for chapter 3. Snapshots: none.");
  });

  it("roll back only with --yes when there is no terminal", async () => {
    const context = await bookContext();
    await commitDelta(
      context.paths,
      delta(1, [updateCharacter("mira", { emotion: "brave" })]),
      options,
    );

    const refused = await storyloom(["rollback", "1"], context.root);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("add --yes");
    expect((await loadState(context.paths.state)).lastChapter).toBe(1);

    const done = await storyloom(["rollback", "1", "--yes"], context.root);
    expect(done.code).toBe(0);
    expect(done.stdout).toContain("Rolled back. The state is at chapter 0.");
    expect((await loadState(context.paths.state)).lastChapter).toBe(0);
  });
});
