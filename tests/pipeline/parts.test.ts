import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  AgentError,
  languageName,
  loadAgent,
  parseAgent,
  renderAgent,
} from "../../src/agents/agent.ts";
import { runArchitect } from "../../src/book/architect.ts";
import { loadBible } from "../../src/book/bible.ts";
import { chapterFile } from "../../src/book/paths.ts";
import { configSchema } from "../../src/config/schema.ts";
import { FakeLLM } from "../../src/llm/fake.ts";
import { withLock } from "../../src/io/lock.ts";
import { loadDimensions } from "../../src/pipeline/audits.ts";
import { describeDelta } from "../../src/pipeline/changes.ts";
import {
  checkPipeline,
  loadPipeline,
  PipelineError,
  type PipelineStep,
} from "../../src/pipeline/definition.ts";
import { diffLines, diffStats } from "../../src/pipeline/diff.ts";
import { builtinRegistry, createRegistry } from "../../src/pipeline/registry.ts";
import { runNextChapter } from "../../src/pipeline/runner.ts";
import { commitChapter, loadState, recoverBook } from "../../src/state/store.ts";
import { makeTempDir, useEnglish } from "../helpers.ts";
import { delta, setupState, updateCharacter } from "../state/fixtures.ts";
import {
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

describe("agents", () => {
  const text = (front: string, body: string) => `---\n${front}\n---\n${body}`;

  it("splits the prompt into system and user parts and drops author comments", () => {
    const agent = parseAgent(
      text(
        "id: helper\noutput: text\ntemperature: 0.3",
        "<!-- for prompt authors -->\nYou help {{book.title}}.\n<!-- user -->\nHello {{name}}.",
      ),
      "helper.md",
    );
    expect(agent).toMatchObject({
      id: "helper",
      route: "helper",
      output: { kind: "text" },
      temperature: 0.3,
      stream: false,
    });
    expect(renderAgent(agent, { book: { title: "Harbor" }, name: "Mira" })).toEqual({
      system: "You help Harbor.",
      user: "Hello Mira.",
    });
  });

  it("explains bad front matter with the file and line", () => {
    const error = (() => {
      try {
        parseAgent(text("id: helper\noutput: json:Poem\ntemperatur: 1", "x"), "helper.md");
      } catch (caught) {
        return caught as AgentError;
      }
    })();
    expect(error?.lines).toEqual([
      "helper.md has invalid front matter:",
      '  helper.md:4:1  temperatur: Unknown setting "temperatur". Check the spelling.',
    ]);
    expect(() => parseAgent(text("id: helper\noutput: json:Poem", "x"), "helper.md")).toThrow(
      "json:Poem",
    );
    expect(() => parseAgent(text("id: other", "x"), "helper.md", "helper")).toThrow(AgentError);
  });

  it("names a missing template variable and the file", () => {
    const agent = parseAgent(text("id: helper", "Write {{chapter.nmber}}."), "helper.md");
    expect(() => renderAgent(agent, { chapter: { number: 1 } })).toThrow(
      expect.objectContaining({
        lines: [
          "Problem in the prompt template helper.md:",
          '  Template variable "chapter.nmber" is missing.',
        ],
      }),
    );
  });

  it("finds agents in the book folder first, then the project, then the defaults", async () => {
    const root = await makeTempDir();
    const bookDir = path.join(root, "books", "b");
    await mkdir(path.join(bookDir, "agents"), { recursive: true });
    await mkdir(path.join(root, "agents"), { recursive: true });
    await writeFile(path.join(root, "agents", "writer.md"), text("id: writer", "project writer"));
    expect((await loadAgent("writer", { projectRoot: root, promptsLocale: "en" })).user).toBe(
      "project writer",
    );
    await writeFile(path.join(bookDir, "agents", "writer.md"), text("id: writer", "book writer"));
    expect(
      (await loadAgent("writer", { bookDir, projectRoot: root, promptsLocale: "en" })).user,
    ).toBe("book writer");
    expect((await loadAgent("planner", { projectRoot: root, promptsLocale: "en" })).output).toEqual(
      { kind: "json", schema: "ChapterIntent" },
    );
    await expect(loadAgent("poet", { promptsLocale: "en" })).rejects.toBeInstanceOf(AgentError);
  });

  it("names languages in the prompt pack's language", () => {
    expect(languageName("ja", "en")).toBe("Japanese");
    expect(languageName("zh-Hans", "en")).toBe("Simplified Chinese");
    expect(languageName("es", "ja")).toBe("スペイン語");
  });
});

describe("pipeline files", () => {
  const registry = builtinRegistry();
  const step = (value: Partial<PipelineStep>): PipelineStep => ({ id: "x", with: [], ...value });

  it("accepts the shipped pipeline", async () => {
    const root = await makeTempDir();
    const steps = await loadPipeline(
      root,
      configSchema.parse({
        providers: { p: { baseURL: "http://localhost:1/v1" } },
        models: { default: { provider: "p", model: "m" } },
      }),
      registry,
    );
    expect(steps.map((s) => s.id)).toEqual([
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
      "gate",
      "commit",
    ]);
  });

  it("names steps, conditions and checks that do not exist", () => {
    const problems = checkPipeline(
      [
        step({ id: "a", run: "compose" }),
        step({ id: "b", run: "polish", when: "isFriday", with: ["spellcheck"] }),
        step({ id: "c", agent: "writer", loop: { backTo: "d" } }),
        step({ id: "a", run: "commit" }),
      ],
      registry,
    );
    expect(problems.map((p) => p.split(":")[0])).toEqual([
      'Step "b"',
      'Step "b"',
      'Step "b"',
      'Step "c"',
      'Two steps have the id "a".',
    ]);
  });

  it("reports a broken project pipeline with its line", async () => {
    const root = await makeTempDir();
    await writeFile(
      path.join(root, "pipeline.yaml"),
      "steps:\n  - { id: plan, agent: planner, run: compose }\n",
    );
    const config = configSchema.parse({
      providers: { p: { baseURL: "http://localhost:1/v1" } },
      models: { default: { provider: "p", model: "m" } },
    });
    const error = await loadPipeline(root, config, registry).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PipelineError);
    expect((error as PipelineError).lines[1]).toContain(
      'Each step needs either "agent" or "run", not both.',
    );
  });

  it("loads plugins only when they are enabled, and warns", async () => {
    const root = await makeTempDir();
    await mkdir(path.join(root, "plugins"));
    await writeFile(
      path.join(root, "plugins", "extra.mjs"),
      "export const steps = { shout: async () => ({ status: 'ok' }) };\nexport const predicates = { always: () => true };\n",
    );
    const base = {
      providers: { p: { baseURL: "http://localhost:1/v1" } },
      models: { default: { provider: "p", model: "m" } },
    };
    const warnings: string[] = [];
    const off = await createRegistry(root, configSchema.parse(base), (key) => warnings.push(key));
    expect(off.steps.has("shout")).toBe(false);
    const on = await createRegistry(
      root,
      configSchema.parse({ ...base, plugins: { enabled: true } }),
      (key) => warnings.push(key),
    );
    expect(on.steps.has("shout")).toBe(true);
    expect(on.predicates.has("always")).toBe(true);
    expect(warnings).toEqual(["pipeline.plugins.warning"]);
  });

  it("reads audit dimensions from the project's audits folder", async () => {
    const root = await makeTempDir();
    expect((await loadDimensions(root)).map((d) => d.id)).toContain("knowledge");
    await mkdir(path.join(root, "audits"));
    await writeFile(
      path.join(root, "audits", "mine.yaml"),
      "dimensions:\n  - { id: humor, description: The jokes land. }\n",
    );
    expect(await loadDimensions(root)).toEqual([{ id: "humor", description: "The jokes land." }]);
  });
});

describe("the bible", () => {
  it("drops guidance comments, the top heading and template cards", async () => {
    const project = await pipelineProject();
    const bible = await loadBible(project.paths);
    expect(bible.premise).toBe("Mira keeps the lighthouse.");
    expect(bible.rules).toBe("");
    expect(bible.characters).toEqual([
      {
        id: "mira",
        name: "Mira",
        aliases: [],
        text: "The keeper's daughter. Speaks little.",
        file: path.join(project.paths.bible, "characters", "mira.md"),
      },
    ]);
    expect(bible.world).toEqual([]);
  });
});

describe("commits", () => {
  it("finishes a commit that was interrupted halfway", async () => {
    const project = await pipelineProject();
    const result = await withLock(project.paths.lock, () =>
      commitChapter(
        project.paths,
        {
          number: 1,
          text: "Chapter one.",
          delta: delta(1, [updateCharacter("mira", { emotion: "calm" })]),
        },
        { language: "en" },
      ),
    );
    expect(result.ok).toBe(true);

    // Simulate a crash after chapter 2 was staged and the journal written, before any move.
    const stagedChapter = `${chapterFile(project.paths, 2)}.commit-dead`;
    const stagedState = `${project.paths.state}.commit-dead`;
    await writeFile(stagedChapter, "Chapter two.\n");
    await mkdir(stagedState);
    for (const name of await readdir(project.paths.state))
      await writeFile(
        path.join(stagedState, name),
        await readFile(path.join(project.paths.state, name)),
      );
    const meta = path.join(stagedState, "meta.json");
    await writeFile(meta, JSON.stringify({ version: 1, lastChapter: 2 }));
    await writeFile(
      path.join(project.paths.dir, ".commit.json"),
      JSON.stringify({
        version: 1,
        moves: [
          {
            from: stagedChapter,
            to: chapterFile(project.paths, 2),
            backup: `${chapterFile(project.paths, 2)}.replaced-dead`,
          },
          {
            from: stagedState,
            to: project.paths.state,
            backup: `${project.paths.state}.replaced-dead`,
          },
        ],
      }),
    );

    await withLock(project.paths.lock, () => recoverBook(project.paths));
    expect(await readFile(chapterFile(project.paths, 2), "utf8")).toBe("Chapter two.\n");
    expect((await loadState(project.paths.state)).lastChapter).toBe(2);
    expect(
      (await readdir(project.paths.dir)).filter(
        (name) => name.includes("replaced") || name.includes("commit"),
      ),
    ).toEqual([]);
  });

  it("cleans up a commit that never got as far as its journal", async () => {
    const project = await pipelineProject();
    await mkdir(`${project.paths.state}.commit-early`);
    await writeFile(`${chapterFile(project.paths, 1)}.commit-early`, "half");
    await withLock(project.paths.lock, () => recoverBook(project.paths));
    expect((await readdir(project.paths.dir)).filter((name) => name.includes("commit"))).toEqual(
      [],
    );
    expect(await readdir(project.paths.chapters)).toEqual([]);
  });
});

describe("the architect", () => {
  it("writes the bible and the starting state from a brief", async () => {
    const project = await pipelineProject();
    // A fresh book without the seed state.
    await rename(project.paths.state, `${project.paths.state}-seeded`);
    const llm = new FakeLLM({
      architect: [
        {
          json: {
            premise: "A keeper's daughter finds a letter.",
            style: "Quiet, close third person.",
            rules: "- No magic.",
            outline: "## Act 1\n- The letter",
            focus: "Start slow.",
            characters: [{ id: "tomás", name: "Tomás", aliases: ["Tom"], card: "A fisherman." }],
            world: [{ id: "harbor town", name: "Harbor Town", text: "Grey stone houses." }],
            operations: [
              {
                op: "add",
                type: "character",
                id: "tomás",
                name: "Tomás",
                aliases: ["Tom"],
                status: "alive",
                location: null,
                emotion: null,
                evidence: "brief",
              },
            ],
          },
        },
      ],
    });
    const result = await runArchitect({
      root: project.root,
      config: project.config,
      paths: project.paths,
      book: project.book,
      llm,
      brief: "A story about a lighthouse.",
    });

    expect(result.state.ok).toBe(true);
    expect(result.files).toContain(path.join("bible", "characters", "tomás.md"));
    expect(await readFile(path.join(project.paths.bible, "premise.md"), "utf8")).toBe(
      "# Premise\n\nA keeper's daughter finds a letter.\n",
    );
    expect(
      await readFile(path.join(project.paths.bible, "world", "harbor-town.md"), "utf8"),
    ).toContain("id: harbor-town");
    expect((await loadBible(project.paths)).characters.map((c) => [c.id, c.aliases])).toEqual([
      ["mira", []],
      ["tomás", ["Tom"]],
    ]);
    expect((await loadState(project.paths.state)).characters.map((c) => c.id)).toEqual(["tomás"]);
    expect(llm.calls[0]?.messages[0]?.content).toContain("A story about a lighthouse.");
  });
});

describe("what the gate shows", () => {
  it("diffs drafts line by line", () => {
    const lines = diffLines("One.\n\nTwo.\nThree.", "One.\nTwo, changed.\nThree.\nFour.");
    expect(lines).toEqual([
      { kind: "same", text: "One." },
      { kind: "removed", text: "Two." },
      { kind: "added", text: "Two, changed." },
      { kind: "same", text: "Three." },
      { kind: "added", text: "Four." },
    ]);
    expect(diffStats(lines)).toEqual({ added: 2, removed: 1 });
  });

  it("describes state changes in plain words", () => {
    const state = setupState();
    const lines = describeDelta(
      delta(1, [
        updateCharacter("mira", {
          location: "lighthouse",
          learns: [{ fact: "The keeper is alive.", source: null }],
          gains: ["حقيبة"],
        }),
        {
          op: "update",
          type: "thread",
          id: "letter",
          status: "resolved",
          title: null,
          payoff: null,
          note: null,
          evidence: "…",
        },
        {
          op: "add",
          type: "character",
          id: "tom",
          name: "Tomás",
          aliases: [],
          status: "alive",
          location: null,
          emotion: null,
          evidence: "…",
        },
      ]),
      state,
    );
    expect(lines).toEqual([
      "Mira → Lighthouse",
      "Mira learns: The keeper is alive.",
      "Mira takes حقيبة جلدية",
      "Who wrote the letter? is now resolved",
      "+ character: Tomás",
    ]);
  });

  it("a whole assisted run reaches the gate with these pieces", async () => {
    const project = await pipelineProject("assisted");
    const llm = new FakeLLM({
      planner: [{ json: intent }],
      writer: [chapterText],
      auditor: [noIssues],
      observer: [moveMira],
      summarizer: summaries(),
    });
    const { ui, views } = scriptedUI([{ action: "pause" }]);
    await runNextChapter(setupFor(project, llm, ui));
    expect(views[0]).toMatchObject({
      changes: ["Mira → Lighthouse"],
      length: { value: 26, unit: "words", min: 5, max: 60 },
    });
  });
});
