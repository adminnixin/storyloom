import { execFile } from "node:child_process";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { packageRoot } from "../src/io/paths.ts";
import { makeTempDir } from "./helpers.ts";

const run = promisify(execFile);
const entry = path.join(packageRoot, "src", "cli", "index.ts");

const blank = {
  name: null,
  addAliases: [],
  status: null,
  location: null,
  emotion: null,
  learns: [],
  gains: [],
  loses: [],
  relationships: [],
};

/** Scripted replies for every agent the CLI may call. */
const script = {
  architect: [
    {
      json: {
        premise: "A keeper's daughter finds a letter.",
        style: "Quiet, close third person.",
        rules: "- No magic.",
        outline: "## Act 1\n- The letter",
        focus: "Start slow.",
        characters: [{ id: "mira", name: "Mira", aliases: [], card: "The keeper's daughter." }],
        world: [],
        operations: [
          {
            op: "add",
            type: "character",
            id: "mira",
            name: "Mira",
            aliases: [],
            status: "alive",
            location: null,
            emotion: null,
            evidence: "brief",
          },
        ],
      },
    },
  ],
  planner: [
    {
      json: {
        title: null,
        summary: "Mira finds a letter.",
        goals: [],
        beats: ["Mira finds the letter"],
        mustInclude: [],
        mustAvoid: [],
        characters: ["mira"],
        threads: [],
      },
    },
  ],
  writer: ["Mira found a letter under the lamp and read it twice before the storm came."],
  auditor: [{ json: { issues: [], summary: null } }],
  observer: [
    {
      json: {
        operations: [
          {
            op: "update",
            type: "character",
            id: "mira",
            ...blank,
            emotion: "uneasy",
            evidence: "read it twice",
          },
        ],
      },
    },
  ],
  summarizer: [{ json: { summary: "Mira finds a letter and reads it twice." } }],
  stylist: ["# Style\n\nShort, plain sentences."],
  ask: [
    { toolCalls: [{ name: "show_state", arguments: { book: null, part: "characters" } }] },
    "Mira is the only character so far.",
  ],
};

async function storyloom(args: string[], cwd: string, scriptFile: string) {
  try {
    const { stdout, stderr } = await run(process.execPath, [entry, ...args], {
      cwd,
      env: { ...process.env, LANG: "en_US.UTF-8", LC_ALL: "", STORYLOOM_FAKE_LLM: scriptFile },
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string };
    return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr };
  }
}

/** A project with one assisted-mode book whose starting state came from the architect. */
async function project() {
  const root = await makeTempDir();
  const scriptFile = path.join(root, "fake-llm.json");
  await writeFile(scriptFile, JSON.stringify(script));
  await storyloom(["init"], root, scriptFile);
  const created = await storyloom(
    ["book", "new", "--title", "Harbor", "--lang", "en", "--brief", scriptFile],
    root,
    scriptFile,
  );
  const bookFile = path.join(root, "books", "harbor", "book.yaml");
  await writeFile(
    bookFile,
    (await readFile(bookFile, "utf8")).replace("{ min: 2000, max: 3500 }", "{ min: 5, max: 100 }"),
  );
  return { root, scriptFile, created };
}

// Each test starts several real CLI processes, so it needs more than the default 5 seconds.
describe("storyloom write next, with scripted replies", { timeout: 60_000 }, () => {
  it("builds the bible from a brief, then writes and commits a chapter with --yes", async () => {
    const { root, scriptFile, created } = await project();
    expect(created.code).toBe(0);
    expect(created.stdout).toContain("The architect wrote 6 bible files.");
    expect(created.stderr).toContain("Using scripted replies");

    const written = await storyloom(["write", "next", "--yes"], root, scriptFile);
    expect(written.code).toBe(0);
    expect(written.stderr).toContain("  plan (planner)…");
    expect(written.stderr).toContain("  revise: skipped (its condition is not met)");
    expect(written.stdout).toContain("Chapter 1 is written: books");
    expect(
      await readFile(path.join(root, "books", "harbor", "chapters", "0001.md"), "utf8"),
    ).toContain("under the lamp");

    const state = await storyloom(["state", "show", "characters", "--json"], root, scriptFile);
    expect(JSON.parse(state.stdout)).toMatchObject({
      lastChapter: 1,
      characters: [{ id: "mira", emotion: { state: "uneasy", since: 1 } }],
    });
  });

  it("waits for review without a terminal, and continues from the gate later", async () => {
    const { root, scriptFile } = await project();
    const waiting = await storyloom(["write", "next"], root, scriptFile);
    expect(waiting.code).toBe(0);
    expect(waiting.stdout).toContain("Chapter 1 is waiting for your review.");
    expect(await readdir(path.join(root, "books", "harbor", "chapters"))).toEqual([]);

    const accepted = await storyloom(["write", "next", "--yes", "--json"], root, scriptFile);
    expect(JSON.parse(accepted.stdout)).toMatchObject({
      ok: true,
      chapters: [{ chapter: 1, status: "committed" }],
    });
  });

  it("runs single steps, and rewrites a chapter", async () => {
    const { root, scriptFile } = await project();
    const planned = await storyloom(["plan"], root, scriptFile);
    expect(planned.code).toBe(0);
    expect(planned.stdout).toContain("Done. Everything is saved in");
    expect(await readdir(path.join(root, "books", "harbor", "runs", "0001"))).toContain(
      "intent.md",
    );

    expect((await storyloom(["write", "next", "--yes"], root, scriptFile)).code).toBe(0);
    const wrongChapter = await storyloom(["draft", "1"], root, scriptFile);
    expect(wrongChapter.stderr).toContain("Only the next chapter (2) can be worked on.");

    const rewritten = await storyloom(["rewrite", "1", "--yes"], root, scriptFile);
    expect(rewritten.code).toBe(0);
    expect(rewritten.stdout).toContain("Chapter 1 is written");
    const trash = await readdir(path.join(root, "books", "harbor", ".trash"));
    expect(trash.some((name) => name.startsWith("rollback-"))).toBe(true);
  });

  it("lets the author write the chapter in copilot mode", async () => {
    const { root, scriptFile } = await project();
    const bookFile = path.join(root, "books", "harbor", "book.yaml");
    await writeFile(
      bookFile,
      (await readFile(bookFile, "utf8")).replace("mode: assisted", "mode: copilot"),
    );
    const planned = await storyloom(["write", "next"], root, scriptFile);
    expect(planned.code).toBe(0);
    expect(planned.stdout).toContain("Chapter 1 is yours to write, in");
    const draft = path.join(root, "books", "harbor", "drafts", "0001.md");
    expect(await readFile(draft, "utf8")).toContain("Mira finds a letter.");

    await writeFile(draft, "Mira took the letter and read it twice by the window.\n");
    const checked = await storyloom(["write", "next", "--yes"], root, scriptFile);
    expect(checked.code).toBe(0);
    expect(checked.stderr).not.toContain("(writer)");
    expect(checked.stdout).toContain("Chapter 1 is written");
    expect(await readFile(path.join(root, "books", "harbor", "chapters", "0001.md"), "utf8")).toBe(
      "Mira took the letter and read it twice by the window.\n",
    );
  });

  it("imports a manuscript and continues after a stop", async () => {
    const { root, scriptFile } = await project();
    await writeFile(
      scriptFile,
      JSON.stringify({ ...script, observer: [{ json: { operations: [] } }] }),
    );
    const file = path.join(root, "novel.txt");
    await writeFile(file, "Chapter 1\nMira kept the letter.\n\nChapter 2\nThe boat came in.\n");

    const asked = await storyloom(["import", file], root, scriptFile);
    expect(asked.code).toBe(1);
    expect(asked.stderr).toContain("Found 2 chapters. They will become chapters 1–2:");

    // The scripted replies cover one chapter, so the second one stops the import.
    const first = await storyloom(["import", file, "--yes"], root, scriptFile);
    expect(first.stderr).toContain("Importing chapter 2 (1 of 2 done)");
    expect(first.stderr).toContain("  audit: skipped (importing: the chapter is already written)");

    const rest = await storyloom(["import", "--yes"], root, scriptFile);
    expect(rest.code).toBe(0);
    expect(rest.stderr).toContain("Continuing the import of");
    expect(rest.stdout).toContain("Imported 2 chapters.");

    const exported = await storyloom(["export", "--format", "epub"], root, scriptFile);
    expect(exported.code).toBe(0);
    expect(exported.stdout).toContain("Exported 2 chapters:");
  });

  it("answers a question with tools through storyloom ask", async () => {
    const { root, scriptFile } = await project();
    const result = await storyloom(
      ["ask", "Who", "is", "in", "the", "book?", "--json"],
      root,
      scriptFile,
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: true,
      command: "ask",
      answer: "Mira is the only character so far.",
    });
    const plain = await storyloom(["ask", "Who is in the book?"], root, scriptFile);
    expect(plain.stderr).toContain('  → show_state {"book":null,"part":"characters"}');
    expect(plain.stdout).toContain("Mira is the only character so far.");
  });

  it("drafts the style guide from a sample", async () => {
    const { root, scriptFile } = await project();
    const sample = path.join(root, "sample.txt");
    await writeFile(sample, "The sea was grey. Mira did not look at it.\n\n“Go,” he said.\n");
    const result = await storyloom(["style", "analyze", sample], root, scriptFile);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Measured: 3 sentences");
    expect(result.stdout).toContain("The old guide was kept in");
    expect(await readFile(path.join(root, "books", "harbor", "bible", "style.md"), "utf8")).toBe(
      "# Style\n\nShort, plain sentences.\n",
    );
  });
});
