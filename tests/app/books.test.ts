import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  listBookSummaries,
  exportBookFile,
  importIntoBook,
  newBook,
  previewBookImport,
  readBibleFile,
  readBook,
  readChapter,
  readDraft,
  saveDraft,
  saveBibleFile,
  writeNextChapter,
  type AppRunUI,
  type ProgressLine,
} from "../../src/app/books.ts";
import { createProject } from "../../src/app/project.ts";
import { bookPaths, draftFile, runDir } from "../../src/book/paths.ts";
import { commitDelta } from "../../src/state/store.ts";
import type { GateView } from "../../src/pipeline/gate.ts";
import { makeTempDir, useEnglish } from "../helpers.ts";

beforeAll(useEnglish);
afterEach(() => {
  delete process.env.STORYLOOM_FAKE_LLM;
});

function value<T>(result: { ok: true; value: T } | { ok: false; error: string[] }): T {
  if (!result.ok) throw new Error(result.error.join("\n"));
  return result.value;
}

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
};

async function projectWithFake() {
  const root = (await createProject(await makeTempDir())).root;
  const file = path.join(root, "fake.json");
  await writeFile(file, JSON.stringify(script));
  process.env.STORYLOOM_FAKE_LLM = file;
  return root;
}

const input = { title: "The Lighthouse", language: "en", genre: null, mode: "assisted" as const };

describe("books in the desktop app", () => {
  it("creates a book with the architect and lists it", async () => {
    const root = await projectWithFake();
    const created = value(await newBook(root, { ...input, brief: "A keeper's daughter." }));
    expect(created.book).toMatchObject({ id: "the-lighthouse", chapters: 0, unfinished: null });
    expect(created.notes.join("\n")).toMatch(/1/u);
    expect(value(await listBookSummaries(root)).map((b) => b.title)).toEqual(["The Lighthouse"]);
    const detail = value(await readBook(root, "the-lighthouse"));
    expect(detail.bible).toContain("premise.md");
    expect(value(await readBibleFile(root, "the-lighthouse", "premise.md")).text).toMatch(
      /letter/u,
    );
  });

  it("refuses bad input and paths outside the bible", async () => {
    const root = await projectWithFake();
    expect((await newBook(root, { title: 3 })).ok).toBe(false);
    value(await newBook(root, { ...input, brief: null }));
    expect((await readBibleFile(root, "the-lighthouse", "../book.yaml")).ok).toBe(false);
    expect((await saveBibleFile(root, "the-lighthouse", "../../x.md", "x")).ok).toBe(false);
    const original = value(await readBibleFile(root, "the-lighthouse", "focus.md"));
    value(
      await saveBibleFile(root, "the-lighthouse", "focus.md", {
        text: "Slow.",
        expectedVersion: original.version,
      }),
    );
    expect(value(await readBibleFile(root, "the-lighthouse", "focus.md")).text).toBe("Slow.");
  });

  it("rejects outdated bible saves without overwriting another editor's version", async () => {
    const root = await projectWithFake();
    value(await newBook(root, { ...input, brief: null }));
    const id = "the-lighthouse";
    const original = value(await readBibleFile(root, id, "focus.md"));
    const first = value(
      await saveBibleFile(root, id, "focus.md", {
        text: "New canon.",
        expectedVersion: original.version,
      }),
    );
    expect(
      (
        await saveBibleFile(root, id, "focus.md", {
          text: "Outdated edit.",
          expectedVersion: original.version,
        })
      ).ok,
    ).toBe(false);
    expect(value(await readBibleFile(root, id, "focus.md"))).toEqual({
      text: "New canon.",
      version: first.version,
    });
  });

  it("binds draft saves to both their opened chapter and content version", async () => {
    const root = await projectWithFake();
    value(await newBook(root, { ...input, mode: "copilot", brief: null }));
    const id = "the-lighthouse";
    const paths = bookPaths(root, id);
    const opened = value(await readDraft(root, id));
    expect(opened.version).toBeNull();
    const saved = value(
      await saveDraft(root, id, {
        chapter: opened.chapter,
        text: "My original.",
        expectedVersion: opened.version,
      }),
    );
    expect(
      (await saveDraft(root, id, { chapter: 1, text: "Stale.", expectedVersion: null })).ok,
    ).toBe(false);
    await commitDelta(paths, { version: 1, chapter: 1, operations: [] }, { language: "en" });
    expect(
      (
        await saveDraft(root, id, {
          chapter: 1,
          text: "Late save.",
          expectedVersion: saved.version,
        })
      ).ok,
    ).toBe(false);
    expect(await readFile(draftFile(paths, 1), "utf8")).toBe("My original.");
    await expect(readFile(draftFile(paths, 2))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("writes a chapter through the review gate", async () => {
    const root = await projectWithFake();
    value(await newBook(root, { ...input, brief: "A keeper's daughter." }));
    const bookFile = path.join(root, "books", "the-lighthouse", "book.yaml");
    const yaml = await readFile(bookFile, "utf8");
    await writeFile(bookFile, yaml.replace("{ min: 2000, max: 3500 }", "{ min: 5, max: 100 }"));
    const lines: ProgressLine[] = [];
    const views: GateView[] = [];
    let decision: "pause" | "accept" = "pause";
    const ui: AppRunUI = {
      progress: (line) => lines.push(line),
      gate: (view, draft) => {
        views.push(view);
        expect(draft).toMatch(/letter/u);
        return Promise.resolve({ action: decision });
      },
      edit: () => Promise.resolve(null),
    };
    const options = { note: null, restart: false };
    const paused = value(await writeNextChapter(root, "the-lighthouse", options, ui));
    expect(paused.status).toBe("awaiting-approval");
    expect(value(await readBook(root, "the-lighthouse")).unfinished).toBe(1);
    expect(lines.some((line) => line.text !== null)).toBe(true);

    decision = "accept";
    const done = value(await writeNextChapter(root, "the-lighthouse", options, ui));
    expect(done).toMatchObject({ chapter: 1, status: "committed" });
    expect(views.at(-1)?.canAccept).toBe(true);
    const detail = value(await readBook(root, "the-lighthouse"));
    expect(detail).toMatchObject({ chapters: 1, unfinished: null });
    expect(detail.chapterList[0]?.length).toBeGreaterThan(5);
    expect(value(await readChapter(root, "the-lighthouse", 1))).toMatch(/letter/u);
  });

  it("previews, imports and exports a manuscript", async () => {
    const root = await projectWithFake();
    // The architect adds Mira, whom the scripted observer then updates.
    value(await newBook(root, { ...input, brief: "A keeper's daughter." }));
    const id = "the-lighthouse";
    const manuscript = "Chapter 1\nMira read it twice.";

    const preview = value(await previewBookImport(root, id, manuscript, null));
    expect(preview).toEqual({
      firstChapter: 1,
      chapters: [{ heading: "Chapter 1", length: 6 }],
      skipped: 0,
      empty: 0,
    });
    const lines: ProgressLine[] = [];
    const ui: AppRunUI = {
      progress: (line) => lines.push(line),
      gate: () => Promise.reject(new Error("an import has no review")),
      edit: () => Promise.resolve(null),
    };
    const staged = { source: "novel.txt", text: manuscript, split: null };
    const done = value(await importIntoBook(root, id, staged, ui));
    expect(done).toMatchObject({ chapter: 1, status: "committed" });
    expect(lines.map((line) => line.text)).toContain("Importing chapter 1 (0 of 1 done)");
    expect(value(await readBook(root, id))).toMatchObject({ chapters: 1, importing: null });

    const out = path.join(root, "out.epub");
    expect(await exportBookFile(root, id, { format: "pdf", out })).toMatchObject({ ok: false });
    expect(value(await exportBookFile(root, id, { format: "epub", out }))).toEqual({
      file: out,
      chapters: 1,
    });
  });

  it("preserves review edits when an external editor changed the same draft", async () => {
    const root = await projectWithFake();
    const id = "the-lighthouse";
    value(await newBook(root, { ...input, brief: "A keeper's daughter." }));
    const paths = bookPaths(root, id);
    await writeFile(
      paths.bookFile,
      (await readFile(paths.bookFile, "utf8")).replace(
        "{ min: 2000, max: 3500 }",
        "{ min: 5, max: 100 }",
      ),
    );
    const ui: AppRunUI = {
      progress: () => undefined,
      gate: () => Promise.resolve({ action: "edit" }),
      edit: async ({ file }) => {
        await writeFile(file, "A newer version from an external editor.");
        return { text: "The author's review edits must also survive." };
      },
    };
    const result = await writeNextChapter(root, id, { note: null, restart: false }, ui);
    expect(result.ok).toBe(false);
    const dir = runDir(paths, 1);
    const backup = (await readdir(dir)).find((name) => name.includes(".author-"));
    expect(backup).toBeDefined();
    expect(await readFile(path.join(dir, backup!), "utf8")).toBe(
      "The author's review edits must also survive.",
    );
    expect(await readFile(path.join(dir, "draft-1.md"), "utf8")).toBe(
      "A newer version from an external editor.",
    );
    expect(value(await readBook(root, id)).chapters).toBe(0);
  });
});
