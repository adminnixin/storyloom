import { readFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Bible } from "../../src/book/bible.ts";
import { runDir } from "../../src/book/paths.ts";
import { configSchema } from "../../src/config/schema.ts";
import { contextBudget, type ContextBudget } from "../../src/context/budget.ts";
import { composeContext, type ComposedContext } from "../../src/context/compose.ts";
import { createTokenEstimator } from "../../src/context/tokens.ts";
import { FakeLLM } from "../../src/llm/fake.ts";
import { buildMemory } from "../../src/memory/retrieve.ts";
import { runNextChapter } from "../../src/pipeline/runner.ts";
import { emptyState, type StoryState } from "../../src/state/schema.ts";
import { useEnglish } from "../helpers.ts";
import {
  chapterText,
  intent,
  moveMira,
  noIssues,
  pipelineProject,
  scriptedUI,
  setupFor,
} from "../pipeline/helpers.ts";

beforeAll(useEnglish);

describe("token estimate", () => {
  it("counts by script and can be tuned", () => {
    const estimate = createTokenEstimator();
    expect(estimate("")).toBe(0);
    expect(estimate("abcd".repeat(10))).toBe(10);
    expect(estimate("灯塔".repeat(10))).toBe(20);
    expect(estimate("Mira 在灯塔")).toBe(2 + 3);
    expect(createTokenEstimator({ han: 2 })("灯塔".repeat(10))).toBe(10);
  });
});

describe("context budget", () => {
  const config = (extra: Record<string, unknown> = {}) =>
    configSchema.parse({
      providers: { p: { baseURL: "http://localhost:1/v1" } },
      models: {
        default: { provider: "p", model: "small" },
        routes: { writer: { model: "big", maxOutputTokens: 8000 } },
        contextWindow: { big: 128000 },
      },
      ...extra,
    });

  it("subtracts the output and the reserve from the model's window", () => {
    expect(
      contextBudget({ config: config(), route: "writer", chapterMax: 3000, unit: "words" }),
    ).toEqual({
      provider: "p",
      model: "big",
      window: 128000,
      windowKnown: true,
      output: 8000,
      reserve: 2000,
      limit: 118000,
    });
  });

  it("falls back to the default window and estimates the output from the chapter length", () => {
    const budget = contextBudget({
      config: config({ context: { defaultWindow: 16000, reserveTokens: 1000 } }),
      route: "planner",
      chapterMax: 4000,
      unit: "characters",
    });
    expect(budget).toMatchObject({ model: "small", window: 16000, windowKnown: false });
    expect(budget.output).toBe(5000);
    expect(budget.limit).toBe(10000);
  });
});

describe("composeContext with a budget", () => {
  const bible: Bible = {
    premise: "",
    outline: "",
    focus: "",
    style: "Close third person.",
    rules: "No magic.",
    characters: [
      { id: "mira", name: "Mira", aliases: [], text: "The keeper's daughter.", file: "mira.md" },
    ],
    world: [
      {
        id: "lamp",
        name: "The lamp",
        aliases: [],
        text: "The lamp turns all night.",
        file: "lamp.md",
      },
      {
        id: "market",
        name: "The market",
        aliases: [],
        text: "Fish are sold at dawn.",
        file: "market.md",
      },
    ],
  };
  const character = (id: string, name: string) => ({
    id,
    name,
    aliases: [],
    status: "alive" as const,
    statusSince: 0,
    location: null,
    knowledge: [],
    inventory: [],
    relationships: [],
    emotion: null,
    introducedIn: 0,
    lastSeenIn: 0,
  });
  const state: StoryState = {
    ...emptyState(),
    lastChapter: 3,
    characters: [character("mira", "Mira"), character("tom", "Tom")],
    summaries: {
      chapters: [
        { chapter: 1, summary: "Mira finds a letter under the lamp." },
        { chapter: 2, summary: "Tom mends the boat." },
        { chapter: 3, summary: "A storm comes." },
      ],
      arcs: [],
      book: "A letter arrives at the lighthouse.",
    },
  };
  const memory = buildMemory({
    chapters: [{ number: 1, text: "Mira found the letter under the lamp. She kept it." }],
    state,
    language: "en",
    unit: "words",
    chunkLength: 50,
  });
  const limits = (limit: number): ContextBudget => ({
    provider: "p",
    model: "m",
    window: limit + 3000,
    windowKnown: true,
    output: 2000,
    reserve: 1000,
    limit,
  });
  const compose = (limit?: number): ComposedContext =>
    composeContext({
      bible,
      state,
      intent,
      previous: [],
      language: "en",
      memory,
      recall: { passages: 5, facts: 5 },
      ...(limit === undefined
        ? {}
        : { budget: { limits: limits(limit), estimate: createTokenEstimator() } }),
    });

  it("keeps everything without a budget", () => {
    const context = compose();
    expect(context.story.book).toEqual(["A letter arrives at the lighthouse."]);
    expect(context.story.chapters[0]?.items.map((c) => c.chapter)).toEqual([1, 2, 3]);
    expect(context.story.arcs).toEqual([]);
    expect(context.recalled[0]?.items[0]?.text).toContain("letter under the lamp");
    expect(context.others).toEqual([
      { items: [{ id: "tom", name: "Tom", status: "alive", location: "—" }] },
    ]);
    expect(context.world.map((w) => w.id)).toEqual(["lamp", "market"]);
    expect(context.budget).toMatchObject({ overLimit: false, dropped: { chapters: 0, world: 0 } });
  });

  it("trims the least relevant parts first and never the protected ones", () => {
    const full = compose(100_000);
    const room = full.budget.used - full.budget.protected;
    // Room for only part of the compressible items.
    const tight = compose(full.budget.protected + Math.floor(room / 2));
    expect(tight.characters).toEqual(full.characters);
    expect(tight.threads).toEqual(full.threads);
    expect(tight.style).toBe(full.style);
    expect(tight.story.book).toEqual(full.story.book);
    expect(tight.others).toEqual([]);
    expect(tight.budget.dropped.others).toBe(1);
    expect(tight.budget.used).toBeLessThanOrEqual(tight.budget.limit ?? 0);
    // The latest chapter summary outlives the oldest.
    const kept = tight.story.chapters[0]?.items.map((c) => c.chapter) ?? [];
    if (kept.length < 3) expect(kept).toContain(3);

    const none = compose(tight.budget.protected);
    expect(none.story).toEqual({ book: [], arcs: [], chapters: [] });
    expect(none.recalled).toEqual([]);
    expect(none.world).toEqual([]);
    expect(none.characters).toEqual(full.characters);

    const over = compose(1);
    expect(over.budget.overLimit).toBe(true);
    expect(over.characters).toEqual(full.characters);
  });
});

describe("the compose step", () => {
  it("gives the writer the story so far and recalled passages, and saves the budget", async () => {
    const project = await pipelineProject("autonomous");
    const llm = new FakeLLM({
      planner: [{ json: intent }, { json: intent }],
      writer: [chapterText, "Morning came over the harbor."],
      auditor: [noIssues, noIssues],
      observer: [moveMira, { json: { operations: [] } }],
      summarizer: [
        { json: { summary: "Mira finds a letter." } },
        { json: { summary: "Morning comes." } },
      ],
    });
    const { ui, events } = scriptedUI();
    const setup = setupFor(project, llm, ui);
    expect((await runNextChapter(setup)).status).toBe("committed");
    expect((await runNextChapter(setup)).status).toBe("committed");

    const writer = llm.calls.filter((call) => call.agent === "writer")[1];
    const prompt = writer?.messages[0]?.content ?? "";
    expect(prompt).toContain("# Earlier chapters\n- Chapter 1: Mira finds a letter.");
    expect(prompt).not.toContain("# The story so far");
    expect(prompt).not.toContain("# Earlier arcs");

    const planner = llm.calls.filter((call) => call.agent === "planner")[1];
    expect(planner?.messages[0]?.content).toContain(
      "# The current arc so far\n- Chapter 1: Mira finds a letter.",
    );

    const saved = JSON.parse(
      await readFile(path.join(runDir(project.paths, 2), "context.json"), "utf8"),
    ) as ComposedContext;
    expect(saved.budget).toMatchObject({
      model: "<model-name>",
      windowKnown: false,
      window: 32000,
      overLimit: false,
    });
    expect(saved.budget.used).toBeGreaterThan(saved.budget.protected);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "warning", messageKey: "pipeline.warn.contextWindow" }),
    );
  });
});
