import { readFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, expect, it } from "vitest";
import { FakeLLM } from "../../src/llm/fake.ts";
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

it.each(["length", "filtered", "error"] as const)(
  "keeps %s output for recovery without accepting it as a draft",
  async (finishReason) => {
    const project = await pipelineProject("autonomous");
    const llm = new FakeLLM({
      planner: [{ json: intent }],
      writer: [{ text: chapterText, finishReason }],
    });
    const result = await runNextChapter(setupFor(project, llm, scriptedUI().ui));
    expect(result.status).toBe("failed");
    expect(result.run.manifest.error?.messageKey).toBe("pipeline.agent.incomplete");
    expect(result.run.draft).toBeUndefined();
    expect(await readFile(path.join(result.run.dir, "incomplete-output.md"), "utf8")).toBe(
      chapterText,
    );
    expect((await loadState(project.paths.state)).lastChapter).toBe(0);
  },
);

it("rejects invented evidence after the observer retry and preserves the previous state", async () => {
  const project = await pipelineProject("assisted");
  const invented = {
    json: {
      operations: moveMira.json.operations.map((op) => ({
        ...op,
        evidence: "This never happened.",
      })),
    },
  };
  const llm = new FakeLLM({
    planner: [{ json: intent }],
    writer: [chapterText],
    auditor: [noIssues],
    observer: [invented, invented],
    summarizer: summaries(),
  });
  const { ui, views } = scriptedUI([{ action: "accept" }]);
  const result = await runNextChapter(setupFor(project, llm, ui));
  expect(result.status).toBe("awaiting-approval");
  expect(views[0]?.canAccept).toBe(false);
  expect(views[0]?.problems.join(" ")).toContain("does not occur");
  expect((await loadState(project.paths.state)).lastChapter).toBe(0);
});

it.each(["approval", "allow", "required"] as const)(
  "records or refuses blocking exceptions under %s policy",
  async (policy) => {
    const project = await pipelineProject(policy === "allow" ? "autonomous" : "assisted");
    project.config.pipeline.maxRevisions = 0;
    if (policy === "allow") project.config.pipeline.blockingIssues = "allow";
    if (policy === "required") project.config.pipeline.requiredAuditDimensions = ["intent"];
    const llm = new FakeLLM({
      planner: [{ json: intent }],
      writer: [chapterText],
      auditor: [blocking, blocking],
      reviser: [chapterText],
      observer: [moveMira],
      summarizer: summaries(),
    });
    const { ui, views } = scriptedUI([{ action: "accept" }]);
    const result = await runNextChapter(setupFor(project, llm, ui));
    if (policy === "required") {
      expect(result.status).toBe("awaiting-approval");
      expect(views[0]?.canAccept).toBe(false);
    } else {
      expect(result.status).toBe("committed");
      expect(result.run.manifest.qualityDecision).toMatchObject({
        draftHash: result.run.manifest.draftHash,
        blockingCount: 1,
        approved: policy === "approval",
        blockingIssues: policy === "allow" ? "allow" : "require-approval",
      });
    }
  },
);
