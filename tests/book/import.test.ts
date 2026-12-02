import { readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadChapterRules } from "../../src/book/chapter-rules.ts";
import {
  pendingImport,
  previewImport,
  runImport,
  splitManuscript,
  stageImport,
} from "../../src/book/import.ts";
import { chapterFile, draftFile } from "../../src/book/paths.ts";
import { runNextChapter } from "../../src/pipeline/runner.ts";
import { FakeLLM } from "../../src/llm/fake.ts";
import { loadState } from "../../src/state/store.ts";
import { useEnglish } from "../helpers.ts";
import {
  chapterText,
  intent,
  noIssues,
  pipelineProject,
  scriptedUI,
  setupFor,
  summaries,
} from "../pipeline/helpers.ts";

beforeAll(useEnglish);

const split = async (language: string, text: string) =>
  splitManuscript(text, (await loadChapterRules("/nowhere", language)).split);
const headings = (result: Awaited<ReturnType<typeof split>>) =>
  result.chapters.map((c) => c.heading);

describe("splitting a manuscript", () => {
  it("finds English chapters in numbers, words and roman numerals", async () => {
    const result = await split(
      "en",
      "HARBOR LIGHT\nby M.\n\nChapter 1\nThe sea.\n\nCHAPTER TWO\nThe boat.\n\nChapter XII: Storm\nRain.",
    );
    expect(headings(result)).toEqual(["Chapter 1", "CHAPTER TWO", "Chapter XII: Storm"]);
    expect(result.skipped).toBe(2);
    expect(result.chapters[0]?.text).toBe("# Chapter 1\n\nThe sea.");
  });

  it("finds Chinese, Japanese, Spanish, Russian and Arabic chapters", async () => {
    expect(headings(await split("zh-Hans", "第一章 灯塔\n夜深了。\n第12章\n风很大。"))).toEqual([
      "第一章 灯塔",
      "第12章",
    ]);
    expect(headings(await split("ja", "第一話\n夜だった。\n第二章 嵐\n雨が降った。"))).toEqual([
      "第一話",
      "第二章 嵐",
    ]);
    expect(headings(await split("es", "Capítulo 1\nEl mar.\nCapítulo dos\nEl barco."))).toEqual([
      "Capítulo 1",
      "Capítulo dos",
    ]);
    expect(headings(await split("ru", "Глава 1\nМоре.\nГлава вторая\nЛодка."))).toEqual([
      "Глава 1",
      "Глава вторая",
    ]);
    expect(headings(await split("ar", "الفصل الأول\nالبحر.\nالفصل الثاني\nالقارب."))).toEqual([
      "الفصل الأول",
      "الفصل الثاني",
    ]);
  });

  it("uses Markdown headings in every language", async () => {
    const result = await split("de", "# Eins\n\nDas Meer.\n\n# Zwei\n\nDas Boot.");
    expect(result.chapters.map((c) => c.text)).toEqual([
      "# Eins\n\nDas Meer.",
      "# Zwei\n\nDas Boot.",
    ]);
  });

  it("leaves out a table of contents and keeps a file without chapter lines whole", async () => {
    const toc = await split("en", "Chapter 1\nChapter 2\n\nChapter 1\nOne.\n\nChapter 2\nTwo.");
    expect(headings(toc)).toEqual(["Chapter 1", "Chapter 2"]);
    expect(toc.empty).toBe(2);
    const whole = await split("en", "Just one long story.\n\nThe end.");
    expect(whole.chapters).toEqual([{ heading: null, text: "Just one long story.\n\nThe end." }]);
  });

  it("takes a one-off pattern instead of chapters.yaml", async () => {
    const project = await pipelineProject("assisted");
    const preview = await previewImport(
      project.root,
      project.paths,
      project.book,
      "~ 1 ~\nOne two.\n~ 2 ~\nThree.",
      "^~ \\d+ ~$",
    );
    expect(headings(preview)).toEqual(["~ 1 ~", "~ 2 ~"]);
    expect(preview).toMatchObject({ firstChapter: 1, lengths: [3, 2] });
    await expect(
      previewImport(project.root, project.paths, project.book, "x", "(unclosed"),
    ).rejects.toThrow(/not a valid regular expression/u);
  });
});

describe("importing", () => {
  const manuscript = [
    "Chapter 1",
    "Mira climbed the stairs of the lighthouse.",
    "",
    "Chapter 2",
    "The boat came in at low tide.",
    "",
    "Chapter 3",
    "She read the letter again.",
  ].join("\n");
  const noChanges = { json: { operations: [] } };

  it("recovers an interrupted state swap under the lock before resuming import", async () => {
    const project = await pipelineProject("assisted");
    const preview = await previewImport(
      project.root,
      project.paths,
      project.book,
      "A short imported chapter.",
      null,
    );
    await stageImport(project.paths, "new.txt", preview);
    await rename(project.paths.state, `${project.paths.state}.old-interrupted`);
    const outcome = await runImport(
      setupFor(
        project,
        new FakeLLM({ observer: [noChanges], summarizer: summaries(1) }),
        scriptedUI().ui,
      ),
    );
    expect(outcome.done).toBe(true);
    expect((await loadState(project.paths.state)).lastChapter).toBe(1);
  });

  it("refuses to stage over an unfinished generated chapter", async () => {
    const project = await pipelineProject("assisted");
    const llm = new FakeLLM({
      planner: [{ json: intent }],
      writer: [chapterText],
      auditor: [noIssues],
      observer: [noChanges],
      summarizer: summaries(),
    });
    await runNextChapter(setupFor(project, llm, scriptedUI().ui));
    const preview = await previewImport(
      project.root,
      project.paths,
      project.book,
      manuscript,
      null,
    );
    await expect(stageImport(project.paths, "new.txt", preview)).rejects.toThrow(
      "book.import.conflict",
    );
    expect(await pendingImport(project.paths)).toBeNull();
    expect((await loadState(project.paths.state)).lastChapter).toBe(0);
    await expect(readFile(draftFile(project.paths, 1))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps the manifest when a required draft is missing and blocks normal generation", async () => {
    const project = await pipelineProject("assisted");
    const preview = await previewImport(
      project.root,
      project.paths,
      project.book,
      manuscript,
      null,
    );
    const manifest = await stageImport(project.paths, "new.txt", preview);
    await rm(draftFile(project.paths, 1));
    const setup = setupFor(project, new FakeLLM({}), scriptedUI().ui);
    await expect(runImport(setup)).rejects.toThrow("book.import.missingDraft");
    expect(await pendingImport(project.paths)).toEqual(manifest);
    await expect(runNextChapter(setup)).rejects.toThrow("book.import.inProgress");
    expect((await loadState(project.paths.state)).lastChapter).toBe(0);
  });

  it("does not treat a damaged import record as authorization for a new run", async () => {
    const project = await pipelineProject("assisted");
    await writeFile(path.join(project.paths.dir, "import.json"), "{ broken");
    await expect(pendingImport(project.paths)).rejects.toThrow("book.import.invalid");
    await expect(
      runNextChapter(setupFor(project, new FakeLLM({}), scriptedUI().ui)),
    ).rejects.toThrow("book.import.invalid");
  });

  it("rebuilds the state chapter by chapter and continues after a stop", async () => {
    const project = await pipelineProject("assisted");
    const preview = await previewImport(
      project.root,
      project.paths,
      project.book,
      manuscript,
      null,
    );
    await stageImport(project.paths, "novel.txt", preview);
    expect(await pendingImport(project.paths)).toMatchObject({ first: 1, last: 3 });
    await expect(stageImport(project.paths, "again.txt", preview)).rejects.toThrow(
      "book.import.inProgress",
    );

    // Replies for one chapter only: the second chapter's observer call fails.
    const llm = new FakeLLM({ observer: [noChanges], summarizer: summaries(1) });
    const seen: number[] = [];
    await expect(
      runImport(setupFor(project, llm, scriptedUI().ui), ({ chapter }) => seen.push(chapter)),
    ).rejects.toThrow();
    expect(seen).toEqual([1, 2]);
    expect((await loadState(project.paths.state)).lastChapter).toBe(1);

    llm.add("observer", noChanges, noChanges).add("summarizer", ...summaries(2));
    const { ui, events, views } = scriptedUI();
    const outcome = await runImport(setupFor(project, llm, ui));

    expect(outcome.done).toBe(true);
    expect(outcome.results.map((r) => r.chapter)).toEqual([2, 3]);
    expect((await loadState(project.paths.state)).lastChapter).toBe(3);
    expect(await readFile(chapterFile(project.paths, 3), "utf8")).toBe(
      "# Chapter 3\n\nShe read the letter again.\n",
    );
    // Only the steps that read the chapter: no planner, writer, auditor or review.
    expect([...new Set(llm.calls.map((call) => call.agent))]).toEqual(["observer", "summarizer"]);
    expect(views).toEqual([]);
    expect(events).toContainEqual({ type: "skipped", step: "audit", reason: "import" });
    expect(await pendingImport(project.paths)).toBeNull();
    expect(await readdir(project.paths.drafts)).toEqual(["0001.md", "0002.md", "0003.md"]);
    expect((await readdir(project.paths.trash)).some((n) => n.startsWith("import-"))).toBe(true);
    // The seed state (0000) and one snapshot before each imported chapter.
    expect(await readdir(project.paths.snapshots)).toEqual(["0000", "0001", "0002", "0003"]);
  });
});
