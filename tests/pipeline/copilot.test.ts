import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { analyzeStyle, cutSample, hasAuthorText, measureSample } from "../../src/book/style.ts";
import { chapterFile, draftFile } from "../../src/book/paths.ts";
import { FakeLLM } from "../../src/llm/fake.ts";
import { authorText, draftTemplate } from "../../src/pipeline/copilot.ts";
import { runNextChapter } from "../../src/pipeline/runner.ts";
import { loadState } from "../../src/state/store.ts";
import { useEnglish } from "../helpers.ts";
import {
  blocking,
  chapterText,
  intent,
  moveMira,
  noIssues,
  pipelineProject,
  scriptedUI,
  setupFor,
  summaries,
} from "./helpers.ts";

beforeAll(useEnglish);

const agents = (llm: FakeLLM) => llm.calls.map((call) => call.agent);

describe("copilot mode", () => {
  it("plans, waits for the author, then checks and commits their chapter", async () => {
    const project = await pipelineProject("copilot");
    const llm = new FakeLLM({
      planner: [{ json: intent }],
      auditor: [blocking],
      observer: [moveMira],
      summarizer: summaries(),
    });

    const first = await runNextChapter(setupFor(project, llm, scriptedUI().ui));
    expect(first.status).toBe("awaiting-author");
    const file = draftFile(project.paths, 1);
    expect(first.draft).toBe(file);
    const template = await readFile(file, "utf8");
    expect(template).toContain("Mira climbs the lighthouse and finds a letter.");
    expect(template).toContain("- revealing who wrote it");
    expect(authorText(template)).toBe("");
    expect(agents(llm)).toEqual(["planner"]);

    // Nothing written yet: running again keeps waiting, without planning again.
    const again = await runNextChapter(setupFor(project, llm, scriptedUI().ui));
    expect(again.status).toBe("awaiting-author");
    expect(agents(llm)).toEqual(["planner"]);

    await writeFile(file, `${template}${chapterText}\n`);
    const { ui, events, views } = scriptedUI([{ action: "accept" }]);
    const second = await runNextChapter(setupFor(project, llm, ui));

    expect(second.status).toBe("committed");
    // No writer, and no reviser even with a blocking issue: the author's text is kept.
    expect(agents(llm)).toEqual(["planner", "auditor", "observer", "summarizer"]);
    expect(events).toContainEqual({ type: "skipped", step: "revise", reason: "copilot" });
    expect(views).toHaveLength(1);
    expect(views[0]?.issues.map((issue) => issue.dimension)).toContain("intent");
    expect(await readFile(chapterFile(project.paths, 1), "utf8")).toBe(`${chapterText}\n`);
    expect((await loadState(project.paths.state)).lastChapter).toBe(1);
    // Archive a copy without removing a file an external editor may still be using.
    expect(await readFile(file, "utf8")).toBe(`${template}${chapterText}\n`);
    expect((await readdir(project.paths.trash)).some((name) => name.endsWith("0001.md"))).toBe(
      true,
    );
  });

  it("rechecks the latest source on resume and preserves it after commit", async () => {
    const project = await pipelineProject("copilot");
    await mkdir(project.paths.drafts, { recursive: true });
    const file = draftFile(project.paths, 1);
    await writeFile(file, chapterText);
    const llm = new FakeLLM({
      planner: [{ json: intent }],
      auditor: [noIssues, blocking],
      observer: [moveMira, { json: { operations: [] } }],
      summarizer: summaries(),
    });
    expect((await runNextChapter(setupFor(project, llm, scriptedUI().ui))).status).toBe(
      "awaiting-approval",
    );
    const edited = "Mira changed her mind and left the letter beside the lighthouse stairs.";
    await writeFile(file, edited);
    const resumed = await runNextChapter(
      setupFor(project, llm, scriptedUI([{ action: "accept" }]).ui),
    );
    expect(resumed.status).toBe("committed");
    expect(agents(llm).filter((a) => a === "auditor")).toHaveLength(2);
    expect(agents(llm)).not.toContain("reviser");
    expect(await readFile(chapterFile(project.paths, 1), "utf8")).toBe(`${edited}\n`);
    expect(await readFile(file, "utf8")).toBe(edited);
  });

  it("never sends the author's text to the normalizer", async () => {
    const project = await pipelineProject("copilot");
    await mkdir(project.paths.drafts, { recursive: true });
    await writeFile(
      draftFile(project.paths, 1),
      Array.from({ length: 30 }, () => "The sea was grey and the wind was cold.").join(" "),
    );
    const llm = new FakeLLM({
      planner: [{ json: intent }],
      auditor: [{ json: { issues: [], summary: null } }],
      observer: [{ json: { operations: [] } }],
      summarizer: summaries(),
    });
    const { ui, events, views } = scriptedUI([{ action: "accept" }]);
    const result = await runNextChapter(setupFor(project, llm, ui));

    expect(result.status).toBe("committed");
    expect(agents(llm)).not.toContain("normalizer");
    expect(events).toContainEqual({ type: "skipped", step: "normalize", reason: "copilot" });
    expect(views[0]?.issues.map((issue) => issue.dimension)).toContain("length");
  });

  it("writes the plan as a comment that cannot end early", () => {
    const text = draftTemplate(3, { ...intent, summary: "A <!-- trick --> here" });
    expect(text.startsWith("<!--\n")).toBe(true);
    expect(text.match(/-->/gu)).toHaveLength(1);
    expect(authorText(`${text}Her own words.`)).toBe("Her own words.");
  });
});

describe("style analysis", () => {
  it("measures a sample in the book's unit", () => {
    const stats = measureSample("“Go,” she said.\n\nHe went. It rained.", "en", "words");
    // "Go," is 3 of the 27 visible characters.
    expect(stats).toMatchObject({ length: 7, sentences: 3, paragraphs: 2, dialogue: 11 });
    expect(measureSample("「行こう」と彼は言った。", "ja", "characters").length).toBe(12);
  });

  it("cuts a long sample at a paragraph", () => {
    const text = "One two three.\n\nFour five six.\n\nSeven.";
    expect(cutSample(text, 20)).toEqual({ text: "One two three.", cut: true });
    expect(cutSample(text, 1000).cut).toBe(false);
  });

  it("tells a filled guide from the template", () => {
    expect(hasAuthorText("# Style\n\n<!--\n- POV\n-->\n")).toBe(false);
    expect(hasAuthorText("# Style\n\nShort sentences.")).toBe(true);
  });

  it("drafts bible/style.md and keeps the old guide in .trash/", async () => {
    const project = await pipelineProject("assisted");
    const llm = new FakeLLM({ stylist: ["## Voice\nDry and close."] });
    const result = await analyzeStyle({
      ...project,
      llm,
      sample: "Mira climbed. The wind was cold.\n\n“Who wrote it?” she asked.",
      maxCharacters: 20_000,
      now: () => new Date("2026-10-19T09:00:00Z"),
    });

    const prompt = llm.calls[0]?.messages[0]?.content ?? "";
    expect(prompt).toContain("Length of the sample: 11 words");
    expect(prompt).toContain("“Who wrote it?” she asked.");
    expect(await readFile(result.file, "utf8")).toBe("# Style\n\n## Voice\nDry and close.\n");
    expect(result.previous).toBe(path.join(project.paths.trash, "style-2026-10-19T09-00-00Z.md"));
    expect(await readFile(result.previous ?? "", "utf8")).toContain("Close third person");
  });
});
