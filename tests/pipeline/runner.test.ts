import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { chapterFile, runDir, snapshotDir } from "../../src/book/paths.ts";
import { FakeLLM } from "../../src/llm/fake.ts";
import { StructuredOutputError } from "../../src/llm/structured.ts";
import { runNextChapter } from "../../src/pipeline/runner.ts";
import { listSnapshots, loadState } from "../../src/state/store.ts";
import { useEnglish } from "../helpers.ts";
import {
  badDelta,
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
const prompt = (llm: FakeLLM, agent: string, nth = 0) => {
  const call = llm.calls.filter((c) => c.agent === agent)[nth];
  return `${call?.system ?? ""}\n${call?.messages[0]?.content ?? ""}`;
};

describe("write next (autonomous)", () => {
  it("plans, drafts, audits, extracts, settles and commits a chapter", async () => {
    const project = await pipelineProject("autonomous");
    const llm = new FakeLLM({
      planner: [{ json: intent }],
      writer: [chapterText],
      auditor: [noIssues],
      observer: [moveMira],
      summarizer: summaries(),
    });
    const { ui, views, events } = scriptedUI();

    const result = await runNextChapter(setupFor(project, llm, ui));

    expect(result).toMatchObject({
      chapter: 1,
      status: "committed",
      file: chapterFile(project.paths, 1),
    });
    expect(agents(llm)).toEqual(["planner", "writer", "auditor", "observer", "summarizer"]);
    expect(views).toEqual([]);
    expect(await readFile(chapterFile(project.paths, 1), "utf8")).toBe(`${chapterText}\n`);

    const state = await loadState(project.paths.state);
    expect(state.lastChapter).toBe(1);
    expect(state.characters[0]).toMatchObject({ location: "lighthouse", lastSeenIn: 1 });
    expect(await listSnapshots(project.paths)).toEqual([0, 1]);
    expect((await loadState(snapshotDir(project.paths, 1))).characters[0]?.location).toBe("harbor");

    expect((await readdir(runDir(project.paths, 1))).sort()).toEqual([
      "audit-1.json",
      "context.json",
      "delta.json",
      "draft-1.md",
      "intent.json",
      "intent.md",
      "run.json",
      "settle.json",
    ]);
    const manifest = JSON.parse(
      await readFile(path.join(runDir(project.paths, 1), "run.json"), "utf8"),
    ) as { status: string; history: { step: string; outcome: string }[] };
    expect(manifest.status).toBe("committed");
    expect(manifest.history.map((h) => `${h.step}:${h.outcome}`)).toEqual([
      "plan:ok",
      "compose:ok",
      "draft:ok",
      "length:ok",
      "audit:ok",
      "revise:skipped",
      "extract:ok",
      "settle:ok",
      "summarize:ok",
      "rollup:skipped",
      "gate:skipped",
      "commit:ok",
    ]);
    expect(state.summaries.chapters).toEqual([
      { chapter: 1, summary: "Mira climbs the lighthouse and keeps a letter." },
    ]);
    expect(prompt(llm, "summarizer")).toContain(chapterText);
    expect(await readFile(path.join(runDir(project.paths, 1), "intent.md"), "utf8")).toContain(
      "## Beats\n\n- Mira climbs the stairs",
    );
    expect(
      events.filter((e) => e.type === "start").map((e) => (e.type === "start" ? e.step : "")),
    ).toContain("commit");
  });

  it("gives the writer the plan, the cast and the language, twice", async () => {
    const project = await pipelineProject("autonomous");
    const llm = new FakeLLM({
      planner: [{ json: intent }],
      writer: [chapterText],
      auditor: [noIssues],
      observer: [moveMira],
      summarizer: summaries(),
    });
    await runNextChapter(setupFor(project, llm, scriptedUI().ui));

    const writer = prompt(llm, "writer");
    expect(writer.match(/write ONLY in English \(en\)/giu)).toHaveLength(2);
    expect(writer).toContain("- She finds the letter under the lamp");
    expect(writer).toContain("## Mira (mira)\nThe keeper's daughter. Speaks little.");
    expect(writer).toContain("Now: status alive, at Harbor");
    expect(writer).toContain("Who wrote the letter? (open) — planned payoff: The keeper.");
    expect(writer).not.toContain("<!--");
    expect(prompt(llm, "planner")).toContain("Mira keeps the lighthouse.");
    expect(prompt(llm, "auditor")).toContain("- knowledge: A character knows");
    expect(prompt(llm, "observer")).toContain("- mira: Mira (also: —) — status alive, at Harbor");
  });

  it("revises once and refuses automatic commit when blocking issues remain", async () => {
    const project = await pipelineProject("autonomous");
    const llm = new FakeLLM({
      planner: [{ json: intent }],
      writer: [chapterText],
      auditor: [blocking, blocking],
      reviser: [
        "Mira climbed the stairs of the lighthouse.\n\nShe hid the letter under a loose stone.",
      ],
      observer: [moveMira],
      summarizer: summaries(),
    });
    const result = await runNextChapter(setupFor(project, llm, scriptedUI().ui));

    expect(result.status).toBe("failed");
    expect(result.run.manifest.error?.messageKey).toBe("pipeline.commit.quality");
    expect(agents(llm)).toEqual([
      "planner",
      "writer",
      "auditor",
      "reviser",
      "auditor",
      "observer",
      "summarizer",
    ]);
    expect(prompt(llm, "reviser")).toContain(
      '- [blocking] intent: "kept it" — Hide the letter instead.',
    );
    expect((await loadState(project.paths.state)).lastChapter).toBe(0);
    expect(result.run.draft).toContain("loose stone");
    expect(result.run.manifest.audits).toEqual(["audit-1.json", "audit-2.json"]);
  });

  it("calls the normalizer when the draft is outside the target length", async () => {
    const project = await pipelineProject("autonomous");
    const long = Array.from({ length: 30 }, () => "The sea was grey and the wind was cold.").join(
      " ",
    );
    const llm = new FakeLLM({
      planner: [{ json: intent }],
      writer: [long],
      normalizer: [chapterText],
      auditor: [noIssues],
      observer: [moveMira],
      summarizer: summaries(),
    });
    const { ui, events } = scriptedUI();
    const result = await runNextChapter(setupFor(project, llm, ui));

    expect(result.status).toBe("committed");
    expect(agents(llm)).toEqual([
      "planner",
      "writer",
      "normalizer",
      "auditor",
      "observer",
      "summarizer",
    ]);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "fallback", step: "length", onFail: "normalize" }),
    );
    expect(prompt(llm, "normalizer")).toContain("It has 270 words and must have 5–60.");
    expect(result.run.manifest.length).toMatchObject({ value: 26, unit: "words" });
  });

  it("adds the code checks' findings to the audit", async () => {
    const project = await pipelineProject("autonomous");
    const llm = new FakeLLM({
      planner: [{ json: intent }],
      writer: ["Mira found the letter. Time stood still. She kept it hidden in her coat."],
      auditor: [noIssues],
      observer: [{ json: { operations: [] } }],
      summarizer: summaries(),
    });
    const result = await runNextChapter(setupFor(project, llm, scriptedUI().ui));

    expect(result.status).toBe("committed");
    const audit = JSON.parse(
      await readFile(path.join(runDir(project.paths, 1), "audit-1.json"), "utf8"),
    ) as { issues: { dimension: string; severity: string; evidence: string }[] };
    expect(audit.issues).toContainEqual(
      expect.objectContaining({
        dimension: "lexicon",
        severity: "minor",
        evidence: "Time stood still.",
      }),
    );
  });

  it("lets the observer try again with the problems it caused", async () => {
    const project = await pipelineProject("autonomous");
    const llm = new FakeLLM({
      planner: [{ json: intent }],
      writer: [chapterText],
      auditor: [noIssues],
      observer: [badDelta, moveMira],
      summarizer: summaries(),
    });
    const result = await runNextChapter(setupFor(project, llm, scriptedUI().ui));

    expect(result.status).toBe("committed");
    expect(agents(llm)).toEqual([
      "planner",
      "writer",
      "auditor",
      "observer",
      "observer",
      "summarizer",
    ]);
    expect(prompt(llm, "observer", 1)).toContain("# Your previous answer was rejected");
    expect(prompt(llm, "observer", 1)).toContain('There is no character with the id "ghost".');
  });

  it("never commits state changes that do not check out", async () => {
    const project = await pipelineProject("autonomous");
    const llm = new FakeLLM({
      planner: [{ json: intent }],
      writer: [chapterText],
      auditor: [noIssues],
      observer: [badDelta, badDelta],
      summarizer: summaries(),
    });
    const result = await runNextChapter(setupFor(project, llm, scriptedUI().ui));

    expect(result).toMatchObject({
      status: "failed",
      error: { messageKey: "pipeline.commit.unsettled" },
    });
    expect((await loadState(project.paths.state)).lastChapter).toBe(0);
    expect(await readdir(project.paths.chapters)).toEqual([]);
  });

  it("saves the raw replies when an agent never returns valid JSON", async () => {
    const project = await pipelineProject("autonomous");
    const llm = new FakeLLM({ planner: ["not json at all"] });
    await expect(runNextChapter(setupFor(project, llm, scriptedUI().ui))).rejects.toBeInstanceOf(
      StructuredOutputError,
    );
    const dir = runDir(project.paths, 1);
    expect(await readdir(dir)).toContain("failed-plan.json");
    expect(JSON.parse(await readFile(path.join(dir, "run.json"), "utf8"))).toMatchObject({
      status: "failed",
      cursor: 0,
    });
  });

  it("continues an unfinished run instead of starting over", async () => {
    const project = await pipelineProject("autonomous");
    const llm = new FakeLLM({ planner: [{ json: intent }], summarizer: summaries() });
    const first = await runNextChapter(setupFor(project, llm, scriptedUI().ui), { only: ["plan"] });
    expect(first).toMatchObject({ status: "running" });
    expect(first.run.manifest.cursor).toBe(1);

    llm.add("writer", chapterText).add("auditor", noIssues).add("observer", moveMira);
    const { ui, events } = scriptedUI();
    const second = await runNextChapter(setupFor(project, llm, ui));
    expect(second.status).toBe("committed");
    expect(agents(llm)).toEqual(["planner", "writer", "auditor", "observer", "summarizer"]);
    expect(events[0]).toEqual({ type: "chapter", chapter: 1, resumed: true });
  });

  it("shows the planner how the previous chapter ended", async () => {
    const project = await pipelineProject("autonomous");
    const llm = new FakeLLM({
      planner: [{ json: intent }, { json: intent }],
      writer: [chapterText, "Morning came over the harbor and the boats went out."],
      auditor: [noIssues, noIssues],
      observer: [moveMira, { json: { operations: [] } }],
      summarizer: summaries(),
    });
    const setup = setupFor(project, llm, scriptedUI().ui);
    expect((await runNextChapter(setup)).status).toBe("committed");
    expect((await runNextChapter(setup)).status).toBe("committed");
    expect(prompt(llm, "planner", 1)).toContain("# How chapter 1 ended\nMira climbed the stairs");
    expect((await loadState(project.paths.state)).lastChapter).toBe(2);
  });
});

describe("write next (assisted): the human gate", () => {
  const script = () => ({
    planner: [{ json: intent }],
    writer: [chapterText],
    auditor: [noIssues],
    observer: [moveMira],
    summarizer: summaries(),
  });

  it("commits only after the author accepts, and shows what will change", async () => {
    const project = await pipelineProject("assisted");
    const llm = new FakeLLM(script());
    const { ui, views } = scriptedUI([{ action: "accept" }]);
    const result = await runNextChapter(setupFor(project, llm, ui));

    expect(result.status).toBe("committed");
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({
      chapter: 1,
      counts: { blocking: 0, major: 0, minor: 0 },
      changes: ["Mira → Lighthouse"],
      problems: [],
      canAccept: true,
      diff: null,
      steps: [
        "plan",
        "compose",
        "draft",
        "length",
        "audit",
        "revise",
        "extract",
        "settle",
        "summarize",
        "rollup",
      ],
    });
  });

  it("pauses without a decision and continues later from the gate", async () => {
    const project = await pipelineProject("assisted");
    const llm = new FakeLLM(script());
    const paused = await runNextChapter(
      setupFor(project, llm, scriptedUI([{ action: "pause" }]).ui),
    );
    expect(paused.status).toBe("awaiting-approval");
    expect((await loadState(project.paths.state)).lastChapter).toBe(0);

    const resumed = await runNextChapter(
      setupFor(project, llm, scriptedUI([{ action: "accept" }]).ui),
    );
    expect(resumed.status).toBe("committed");
    expect(llm.calls).toHaveLength(5);
  });

  it("refuses an explicit acceptance for a different draft version", async () => {
    const project = await pipelineProject("assisted");
    const llm = new FakeLLM(script());
    const stopped = await runNextChapter(
      setupFor(project, llm, scriptedUI([{ action: "accept", draftHash: "old-review" }]).ui),
    );
    expect(stopped.status).toBe("awaiting-approval");
    expect((await loadState(project.paths.state)).lastChapter).toBe(0);
  });

  it("redoes the chapter from the chosen step with the author's note", async () => {
    const project = await pipelineProject("assisted");
    const llm = new FakeLLM(script());
    llm
      .add("writer", "Mira did not climb. She waited by the boats, the letter in her coat.")
      .add("auditor", noIssues)
      .add("observer", { json: { operations: [] } });
    const { ui, views } = scriptedUI([
      { action: "reject", from: "draft", note: "Keep her at the harbor." },
      { action: "accept" },
    ]);
    const result = await runNextChapter(setupFor(project, llm, ui));

    expect(result.status).toBe("committed");
    expect(agents(llm)).toEqual([
      "planner",
      "writer",
      "auditor",
      "observer",
      "summarizer",
      "writer",
      "auditor",
      "observer",
      "summarizer",
    ]);
    expect(prompt(llm, "writer", 1)).toContain("# Note from the author\nKeep her at the harbor.");
    expect(views[1]?.diff).toBeNull();
    expect(await readFile(chapterFile(project.paths, 1), "utf8")).toContain("waited by the boats");
  });

  it("re-audits and re-extracts after the author edits the chapter", async () => {
    const project = await pipelineProject("assisted");
    const llm = new FakeLLM(script());
    llm.add("auditor", noIssues).add("observer", moveMira);
    const edited = "Mira climbed the stairs of the lighthouse.\n\nThe letter was gone.";
    const { ui, views } = scriptedUI([{ action: "edit" }, { action: "accept" }], (file) =>
      writeFile(file, edited),
    );
    const result = await runNextChapter(setupFor(project, llm, ui));

    expect(result.status).toBe("committed");
    expect(agents(llm)).toEqual([
      "planner",
      "writer",
      "auditor",
      "observer",
      "summarizer",
      "auditor",
      "observer",
      "summarizer",
    ]);
    expect(prompt(llm, "auditor", 1)).toContain("The letter was gone.");
    expect(prompt(llm, "summarizer", 1)).toContain("The letter was gone.");
    expect(views).toHaveLength(2);
    expect(await readFile(chapterFile(project.paths, 1), "utf8")).toBe(`${edited}\n`);
  });

  it("will not accept a chapter whose state changes have errors", async () => {
    const project = await pipelineProject("assisted");
    const llm = new FakeLLM({ ...script(), observer: [badDelta, badDelta] });
    const { ui, views } = scriptedUI([{ action: "accept" }]);
    const result = await runNextChapter(setupFor(project, llm, ui));

    expect(result.status).toBe("awaiting-approval");
    expect(views[0]?.canAccept).toBe(false);
    expect(views[0]?.problems[0]).toContain('There is no character with the id "ghost".');
  });

  it("keeps manual recheck mode across an interrupted audit and a book mode change", async () => {
    const project = await pipelineProject("assisted");
    const llm = new FakeLLM(script());
    const edited = "Mira kept her own words beside the lamp and watched the rain.";
    await expect(
      runNextChapter(
        setupFor(
          project,
          llm,
          scriptedUI([{ action: "edit" }], (file) => writeFile(file, edited)).ui,
        ),
      ),
    ).rejects.toThrow();
    llm.add("auditor", blocking).add("observer", { json: { operations: [] } });
    const changed = { ...project, book: { ...project.book, mode: "autonomous" as const } };
    const resumed = await runNextChapter(
      setupFor(changed, llm, scriptedUI([{ action: "accept" }]).ui),
    );
    expect(resumed.status).toBe("committed");
    expect(resumed.run.manifest.mode).toBe("assisted");
    expect(agents(llm)).not.toContain("reviser");
    expect(await readFile(chapterFile(project.paths, 1), "utf8")).toBe(`${edited}\n`);
  });

  it("invalidates a stale acceptance when the displayed file changes during the gate", async () => {
    const project = await pipelineProject("assisted");
    const llm = new FakeLLM(script());
    llm.add("auditor", noIssues).add("observer", { json: { operations: [] } });
    let gates = 0;
    const ui = scriptedUI().ui;
    const edited = "Mira wrote a different ending and left the letter beside the lamp.";
    ui.gate = async (view) => {
      if (gates++ === 0) {
        await writeFile(view.draftFile, edited);
        return { action: "accept" };
      }
      return { action: "pause" };
    };
    const stopped = await runNextChapter(setupFor(project, llm, ui));
    expect(stopped.status).toBe("awaiting-approval");
    expect(gates).toBe(2);
    expect((await loadState(project.paths.state)).lastChapter).toBe(0);
    expect(prompt(llm, "observer", 1)).toContain(edited);
    const resumed = await runNextChapter(
      setupFor(project, llm, scriptedUI([{ action: "accept" }]).ui),
    );
    expect(resumed.status).toBe("committed");
    expect(await readFile(chapterFile(project.paths, 1), "utf8")).toBe(`${edited}\n`);
  });
});
