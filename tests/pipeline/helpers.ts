import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createBook } from "../../src/book/create.ts";
import { resolveBook } from "../../src/book/find.ts";
import type { BookMode } from "../../src/book/schema.ts";
import { initProject } from "../../src/cli/init.ts";
import { loadConfig } from "../../src/config/load.ts";
import type { FakeLLM } from "../../src/llm/fake.ts";
import type { GateDecision, GateView } from "../../src/pipeline/gate.ts";
import { builtinRegistry } from "../../src/pipeline/registry.ts";
import type { RunSetup } from "../../src/pipeline/runner.ts";
import type { ProgressEvent, RunUI } from "../../src/pipeline/types.ts";
import type { DeltaOperation } from "../../src/state/delta.ts";
import { commitDelta } from "../../src/state/store.ts";
import { makeTempDir } from "../helpers.ts";
import { delta, updateCharacter } from "../state/fixtures.ts";

export const options = { language: "en" };

/** A project with one small book: a short length target, a bible and a starting state. */
export async function pipelineProject(mode: BookMode = "autonomous") {
  const root = await makeTempDir();
  await initProject(root);
  const created = await createBook(root, { title: "Harbor Light", language: "en", mode });
  const { paths } = created;

  const yaml = await readFile(paths.bookFile, "utf8");
  await writeFile(paths.bookFile, yaml.replace("{ min: 2000, max: 3500 }", "{ min: 5, max: 60 }"));
  await writeFile(
    path.join(paths.bible, "premise.md"),
    "# Premise\n\nMira keeps the lighthouse.\n",
  );
  await writeFile(
    path.join(paths.bible, "style.md"),
    "# Style\n\nClose third person, past tense.\n",
  );
  await mkdir(path.join(paths.bible, "characters"), { recursive: true });
  await writeFile(
    path.join(paths.bible, "characters", "mira.md"),
    "---\nid: mira\nname: Mira\n---\n# Mira\n\nThe keeper's daughter. Speaks little.\n",
  );

  const seed: DeltaOperation[] = [
    {
      op: "add",
      type: "location",
      id: "harbor",
      name: "Harbor",
      description: null,
      parent: null,
      evidence: "brief",
    },
    {
      op: "add",
      type: "location",
      id: "lighthouse",
      name: "Lighthouse",
      description: null,
      parent: "harbor",
      evidence: "brief",
    },
    {
      op: "add",
      type: "character",
      id: "mira",
      name: "Mira",
      aliases: [],
      status: "alive",
      location: "harbor",
      emotion: null,
      evidence: "brief",
    },
    {
      op: "add",
      type: "thread",
      id: "letter",
      title: "Who wrote the letter?",
      payoff: "The keeper.",
      evidence: "brief",
    },
  ];
  const seeded = await commitDelta(paths, delta(0, seed), options);
  if (!seeded.ok) throw new Error("seed failed");

  const config = await loadConfig(root);
  const lookup = await resolveBook(root);
  if (!config.ok || !lookup.ok) throw new Error("project setup failed");
  return { root, paths, book: lookup.book, config: config.config };
}

export type Project = Awaited<ReturnType<typeof pipelineProject>>;

/** A UI that answers the gate from a script and records everything. */
export function scriptedUI(decisions: GateDecision[] = [], edit?: (file: string) => Promise<void>) {
  const queue = [...decisions];
  const events: ProgressEvent[] = [];
  const views: GateView[] = [];
  const ui: RunUI = {
    progress: (event) => void events.push(event),
    gate: (view) => {
      views.push(view);
      return Promise.resolve(queue.shift() ?? { action: "pause" });
    },
    edit: async (file) => {
      await edit?.(file);
      return 0;
    },
  };
  return { ui, events, views };
}

export function setupFor(project: Project, llm: FakeLLM, ui: RunUI): RunSetup {
  return {
    root: project.root,
    config: project.config,
    paths: project.paths,
    book: project.book,
    registry: builtinRegistry(),
    ui,
    llmFor: () => llm,
    now: () => new Date("2026-10-19T09:00:00Z"),
  };
}

export const intent = {
  title: "The Letter",
  summary: "Mira climbs the lighthouse and finds a letter.",
  goals: ["Introduce the letter"],
  beats: ["Mira climbs the stairs", "She finds the letter under the lamp"],
  mustInclude: ["the letter"],
  mustAvoid: ["revealing who wrote it"],
  characters: ["mira"],
  threads: ["letter"],
};

export const chapterText =
  "Mira climbed the stairs of the lighthouse.\n\nUnder the lamp she found a letter with no name on it. She read it twice and kept it.";

export const noIssues = { json: { issues: [], summary: null } };

export const blocking = {
  json: {
    issues: [
      {
        dimension: "intent",
        severity: "blocking",
        evidence: "kept it",
        location: null,
        suggestion: "Hide the letter instead.",
      },
    ],
    summary: null,
  },
};

export const moveMira = {
  json: {
    operations: [
      updateCharacter("mira", {
        location: "lighthouse",
        evidence: "climbed the stairs of the lighthouse",
      }),
    ],
  },
};

export const summary = { json: { summary: "Mira climbs the lighthouse and keeps a letter." } };

/** Enough summarizer replies for runs that summarize more than once. */
export const summaries = (count = 3) => Array.from({ length: count }, () => summary);

export const badDelta = {
  json: { operations: [updateCharacter("ghost", { emotion: "sad", evidence: "Mira climbed" })] },
};
