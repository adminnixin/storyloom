import { beforeAll, describe, expect, it } from "vitest";
import { FakeLLM } from "../../src/llm/fake.ts";
import { runNextChapter } from "../../src/pipeline/runner.ts";
import { emptyState } from "../../src/state/schema.ts";
import { loadState, rollback } from "../../src/state/store.ts";
import { applySummaries, arcRange } from "../../src/state/summaries.ts";
import { useEnglish } from "../helpers.ts";
import {
  chapterText,
  intent,
  moveMira,
  noIssues,
  options,
  pipelineProject,
  scriptedUI,
  setupFor,
} from "./helpers.ts";

beforeAll(useEnglish);

describe("the summary hierarchy (pure)", () => {
  it("adds chapter summaries in order and an arc that starts after the last one", () => {
    let state = emptyState();
    state = applySummaries(state, 2, { chapter: "Two.", arc: null });
    state = applySummaries(state, 1, { chapter: "One.", arc: null });
    expect(state.summaries.chapters.map((c) => c.chapter)).toEqual([1, 2]);
    expect(arcRange(state.summaries, 2)).toEqual({ from: 1, to: 2 });

    state = applySummaries(state, 2, {
      chapter: null,
      arc: { title: "Arrival", summary: "Mira arrives.", book: "Book so far." },
    });
    expect(state.summaries.arcs).toEqual([
      { id: "1-2", title: "Arrival", from: 1, to: 2, summary: "Mira arrives." },
    ]);
    expect(state.summaries.book).toBe("Book so far.");
    expect(arcRange(state.summaries, 5)).toEqual({ from: 3, to: 5 });
    expect(applySummaries(state, 3, { chapter: null, arc: null })).toBe(state);
  });
});

describe("summaries in the pipeline", () => {
  it("summarizes each chapter, rolls up an arc, and rollback restores them", async () => {
    const project = await pipelineProject("autonomous");
    const config = { ...project.config, memory: { ...project.config.memory, arcLength: 2 } };
    const llm = new FakeLLM({
      planner: [{ json: intent }, { json: intent }],
      writer: [chapterText, "Morning came. Mira read the letter again by the boats."],
      auditor: [noIssues, noIssues],
      observer: [moveMira, { json: { operations: [] } }],
      summarizer: [
        { json: { summary: "Mira finds a letter." } },
        { json: { summary: "Mira rereads the letter." } },
      ],
      "summarizer-arc": [
        {
          json: {
            title: "The Letter",
            summary: "Mira finds and rereads a letter.",
            book: "A letter arrives.",
          },
        },
      ],
    });
    const setup = { ...setupFor(project, llm, scriptedUI().ui), config };
    expect((await runNextChapter(setup)).status).toBe("committed");
    expect(llm.calls.some((call) => call.agent === "summarizer-arc")).toBe(false);
    expect((await runNextChapter(setup)).status).toBe("committed");

    const arcCall = llm.calls.find((call) => call.agent === "summarizer-arc");
    expect(arcCall?.route).toBe("summarizer");
    const arcPrompt = arcCall?.messages[0]?.content ?? "";
    expect(arcPrompt).toContain("# Chapters 1–2");
    expect(arcPrompt).toContain("## Chapter 1\nMira finds a letter.");
    expect(arcPrompt).toContain("## Chapter 2\nMira rereads the letter.");
    expect(arcPrompt).not.toContain("# The book before this arc");

    const state = await loadState(project.paths.state);
    expect(state.summaries).toEqual({
      chapters: [
        { chapter: 1, summary: "Mira finds a letter." },
        { chapter: 2, summary: "Mira rereads the letter." },
      ],
      arcs: [
        {
          id: "1-2",
          title: "The Letter",
          from: 1,
          to: 2,
          summary: "Mira finds and rereads a letter.",
        },
      ],
      book: "A letter arrives.",
    });

    await rollback(project.paths, 2, options);
    expect((await loadState(project.paths.state)).summaries).toEqual({
      chapters: [{ chapter: 1, summary: "Mira finds a letter." }],
      arcs: [],
      book: null,
    });
  });
});
