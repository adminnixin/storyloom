import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { BookError, createBook } from "../../src/book/create.ts";
import { resolveBook } from "../../src/book/find.ts";
import { bookIdFromTitle, bookIdProblem } from "../../src/book/id.ts";
import { initProject } from "../../src/cli/init.ts";
import { countLength, resolveLengthUnit } from "../../src/i18n/segment.ts";
import { loadState } from "../../src/state/store.ts";
import { makeTempDir, useEnglish } from "../helpers.ts";

beforeAll(useEnglish);

async function project(): Promise<string> {
  const root = await makeTempDir();
  await initProject(root);
  return root;
}

describe("book ids", () => {
  it.each([
    ["The Lighthouse!", "en", "the-lighthouse"],
    ["灯台守", "ja", "灯台守"],
    ["红楼梦 · 续", "zh-Hans", "红楼梦-续"],
    ["El Faro de Ñandú", "es", "el-faro-de-ñandú"],
    ["حكاية البحر", "ar", "حكاية-البحر"],
    ["İstanbul Geceleri", "tr", "istanbul-geceleri"],
    ["CON", "en", "book-con"],
    ["???", "en", "book"],
  ])("%s (%s) → %s", (title, language, id) => {
    expect(bookIdFromTitle(title, language)).toBe(id);
  });

  it("rejects ids that break on some systems", () => {
    expect(bookIdProblem("my-book")).toBeUndefined();
    expect(bookIdProblem("../evil")).toBe("badCharacters");
    expect(bookIdProblem(".hidden")).toBe("badCharacters");
    expect(bookIdProblem("nul")).toBe("reserved");
    expect(bookIdProblem("")).toBe("empty");
  });
});

describe("createBook", () => {
  it("creates book.yaml, the bible, an empty state and the folders", async () => {
    const root = await project();
    const created = await createBook(root, {
      title: "The Lighthouse",
      language: "en",
      genre: "literary",
      now: new Date("2026-10-19T12:00:00Z"),
    });

    expect(created.paths.id).toBe("the-lighthouse");
    expect(created.lengthUnit).toBe("words");
    expect(created.book).toMatchObject({
      title: "The Lighthouse",
      language: "en",
      genre: "literary",
      mode: "assisted",
      lengthUnit: "auto",
      target: { chapters: null, chapterLength: { min: 2000, max: 3500 } },
      created: "2026-10-19",
    });
    const yaml = await readFile(created.paths.bookFile, "utf8");
    // The template's quoting is kept, which is safer for titles that contain ":".
    expect(yaml).toContain('title: "The Lighthouse"');
    expect(yaml).toContain("# autonomous: the pipeline writes and commits on its own");

    expect((await readdir(created.paths.dir)).sort()).toEqual([
      "bible",
      "book.yaml",
      "chapters",
      "runs",
      "snapshots",
      "state",
    ]);
    expect((await readdir(created.paths.bible)).sort()).toEqual([
      "characters",
      "focus.md",
      "outline.md",
      "premise.md",
      "rules.md",
      "style.md",
      "world",
    ]);
    expect((await loadState(created.paths.state)).lastChapter).toBe(0);
    expect(await readdir(path.join(root, "books"))).toEqual(["the-lighthouse"]);
  });

  it("counts characters for scripts without spaces", async () => {
    const root = await project();
    expect((await createBook(root, { title: "红楼梦", language: "zh-hans" })).lengthUnit).toBe(
      "characters",
    );
    expect((await createBook(root, { title: "ภูเขา", language: "th" })).book.language).toBe("th");
  });

  it("uses a bible template in the book's language when there is one", async () => {
    const root = await project();
    await mkdir(path.join(root, "templates", "ja", "bible"), { recursive: true });
    await writeFile(path.join(root, "templates", "ja", "bible", "premise.md"), "# 前提\n");
    const created = await createBook(root, { title: "灯台守", language: "ja-JP" });
    expect(await readdir(created.paths.bible)).toEqual(["premise.md"]);
  });

  it("refuses bad input and never overwrites a book", async () => {
    const root = await project();
    await createBook(root, { title: "Twice", language: "en" });
    const code = (promise: Promise<unknown>) =>
      promise.catch((error: unknown) => (error as BookError).messageKey);

    expect(await code(createBook(root, { title: "Twice", language: "en" }))).toBe(
      "book.error.exists",
    );
    expect(await code(createBook(root, { title: "  ", language: "en" }))).toBe(
      "book.error.noTitle",
    );
    expect(await code(createBook(root, { title: "X", language: "not a tag" }))).toBe(
      "config.error.invalidLocale",
    );
    expect(await code(createBook(root, { title: "X", language: "en", id: "../x" }))).toBe(
      "book.error.id.badCharacters",
    );
  });
});

describe("resolveBook", () => {
  it("picks the only book, or asks for --book", async () => {
    const root = await project();
    expect(await resolveBook(root)).toMatchObject({ ok: false, messageKey: "book.error.none" });

    await createBook(root, { title: "One", language: "en" });
    expect(await resolveBook(root)).toMatchObject({ ok: true, book: { title: "One" } });

    await createBook(root, { title: "Two", language: "es" });
    expect(await resolveBook(root)).toMatchObject({
      ok: false,
      messageKey: "book.error.choose",
      vars: { books: "one, two" },
    });
    expect(await resolveBook(root, "two")).toMatchObject({ ok: true, book: { language: "es" } });
    expect(await resolveBook(root, "three")).toMatchObject({
      ok: false,
      messageKey: "book.error.notFound",
    });
  });

  it("reports a broken book.yaml with line numbers", async () => {
    const root = await project();
    const created = await createBook(root, { title: "Broken", language: "en" });
    await writeFile(created.paths.bookFile, "title: Broken\nlanguage: en\nmode: turbo\n");
    expect(await resolveBook(root)).toMatchObject({
      ok: false,
      messageKey: "book.error.invalid",
      issues: [{ path: ["mode"], line: 3 }],
    });
  });
});

describe("length counting", () => {
  it("resolves lengthUnit: auto from the language", () => {
    expect(
      ["en", "es", "ar", "ko", "zh-Hant", "ja", "th", "my", "km", "lo"].map((tag) =>
        resolveLengthUnit(tag),
      ),
    ).toEqual([
      "words",
      "words",
      "words",
      "characters",
      "characters",
      "characters",
      "characters",
      "characters",
      "characters",
      "characters",
    ]);
    expect(resolveLengthUnit("ja", "words")).toBe("words");
  });

  it.each([
    ["The keeper's lamp went out.", "words", "en", 5],
    ["José llegó al puerto, cansado.", "words", "es", 5],
    ["وصل محمد إلى الميناء.", "words", "ar", 4],
    ["她慢慢地关上了门。", "characters", "zh-Hans", 9],
    ["さくらは笑った。", "characters", "ja", 8],
    ["👩‍👧 e\u0301", "characters", "en", 2],
  ] as const)("%s → %i %s", (text, unit, language, count) => {
    expect(countLength(text, unit, language)).toBe(count);
  });
});
