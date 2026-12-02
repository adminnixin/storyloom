/** The code steps, conditions and checks that pipeline.yaml can use by name. */
import { loadAgent, type AgentDefinition } from "../../agents/agent.ts";
import type { AuditIssue } from "../../agents/schemas.ts";
import { loadLexicon, runTextChecks } from "../../audit/index.ts";
import { loadChapters } from "../../book/chapters.ts";
import { contextBudget } from "../../context/budget.ts";
import { composeContext } from "../../context/compose.ts";
import { createTokenEstimator } from "../../context/tokens.ts";
import { buildMemory } from "../../memory/retrieve.ts";
import { t } from "../../i18n/index.ts";
import { countLength, resolveLengthUnit } from "../../i18n/segment.ts";
import { applyDelta } from "../../state/apply.ts";
import { formatStateIssue } from "../../state/issues.ts";
import { commitChapter } from "../../state/store.ts";
import { buildGateView } from "../gate.ts";
import { qualityProblems } from "../quality.ts";
import type { Check, Predicate, StepContext, StepFn, StepOutcome } from "../types.ts";
import { runAgentStep } from "./agent.ts";

/** How often the observer gets the settle errors back and may try again. */
const OBSERVER_RETRIES = 1;

const missing = (what: "intent" | "draft" | "delta"): StepOutcome => ({
  status: "failed",
  messageKey: `pipeline.missing.${what}`,
  vars: {},
});

function stateOptions(context: StepContext) {
  return {
    language: context.env.book.language,
    customTypes: context.env.config.state.customTypes,
    requireEvidence: context.env.config.pipeline.requireEvidence,
    ...(context.env.config.pipeline.requireEvidence && context.run.draft !== undefined
      ? { evidenceText: context.run.draft }
      : {}),
  };
}

/** Counts the current draft and records the result in the run. */
export async function measureLength(
  context: StepContext,
): Promise<{ value: number; inRange: boolean } | undefined> {
  const { run, env } = context;
  if (run.draft === undefined) return undefined;
  const unit = resolveLengthUnit(env.book.language, env.book.lengthUnit);
  const { min, max } = env.book.target.chapterLength;
  const value = countLength(run.draft, unit, env.book.language);
  run.manifest.length = { value, unit, min, max };
  await run.save();
  return { value, inRange: value >= min && value <= max };
}

const compose: StepFn = async (context) => {
  const { run, env } = context;
  if (!run.intent) return missing("intent");
  const { config, book, state } = env;
  const unit = resolveLengthUnit(book.language, book.lengthUnit);
  const memory = buildMemory({
    chapters: await loadChapters(env.paths, state.lastChapter),
    state,
    language: book.language,
    unit,
    chunkLength: config.memory.chunkLength[unit],
  });
  const writer = await writerAfter(context);
  const limits = contextBudget({
    config,
    route: writer?.route ?? "writer",
    agentMaxOutput: writer?.maxOutputTokens,
    chapterMax: book.target.chapterLength.max,
    unit,
  });
  if (!limits.windowKnown)
    env.ui.progress({
      type: "warning",
      messageKey: "pipeline.warn.contextWindow",
      vars: { model: limits.model, window: limits.window },
    });

  const composed = composeContext({
    bible: env.bible,
    state,
    intent: run.intent,
    previous: env.previous,
    language: book.language,
    memory,
    recall: { passages: config.memory.passages, facts: config.memory.facts },
    budget: { limits, estimate: createTokenEstimator(config.context.charsPerToken) },
  });
  await run.setContext(composed);
  const { budget } = composed;
  if (budget.overLimit)
    env.ui.progress({
      type: "warning",
      messageKey: "pipeline.warn.contextOverLimit",
      vars: { tokens: budget.protected, limit: limits.limit, model: limits.model },
    });
  const dropped = Object.values(budget.dropped).reduce((sum, n) => sum + n, 0);
  return {
    status: "ok",
    info: {
      messageKey: "pipeline.info.context",
      vars: {
        characters: composed.characters.length,
        threads: composed.threads.length,
        recalled:
          (composed.recalled[0]?.items.length ?? 0) + (composed.facts[0]?.items.length ?? 0),
        tokens: budget.used,
        limit: limits.limit,
        dropped,
      },
    },
  };
};

/** The agent of the first text step after this one: the writer the context is for. */
async function writerAfter(context: StepContext): Promise<AgentDefinition | undefined> {
  const { env, step } = context;
  const from = env.pipeline.findIndex((other) => other.id === step.id);
  const next = env.pipeline
    .slice(from + 1)
    .find((other) => other.agent !== undefined && env.kinds.get(other.id) === "text");
  return next?.agent === undefined ? undefined : loadAgent(next.agent, env.agents);
}

const lengthCheck: StepFn = async (context) => {
  const measured = await measureLength(context);
  const length = context.run.manifest.length;
  if (!measured || !length) return missing("draft");
  const vars = {
    value: length.value,
    unit: t(`book.unit.${length.unit}`),
    min: length.min,
    max: length.max,
  };
  return measured.inRange
    ? { status: "ok", info: { messageKey: "pipeline.info.length", vars } }
    : { status: "failed", messageKey: "pipeline.length.outside", vars };
};

const normalize: StepFn = async (context) => {
  const outcome = await runAgentStep(context, "normalizer");
  if (outcome.status !== "ok") return outcome;
  await measureLength(context);
  return outcome;
};

const settle: StepFn = async (context) => {
  const { run, env } = context;
  if (!run.delta) return missing("delta");
  const result = applyDelta(env.state, run.delta, stateOptions(context));
  await run.setSettle(result.ok, result.issues);
  const errors = result.issues.filter((issue) => issue.severity === "error");

  if (!result.ok && run.manifest.observerRetries < OBSERVER_RETRIES) {
    // Give the observer the problems and let it try once more.
    const observer = env.pipeline.find((step) => env.kinds.get(step.id) === "observe");
    if (observer) {
      run.manifest.observerRetries++;
      run.manifest.feedback = [errors.map(formatStateIssue).join("\n")];
      await run.save();
      return { status: "restart", from: observer.id, note: null };
    }
  }
  if (result.ok) {
    run.manifest.feedback = [];
    await run.save();
  }
  return {
    status: "ok",
    info: {
      messageKey: result.ok ? "pipeline.info.settled" : "pipeline.info.settleErrors",
      vars: {
        operations: run.delta.operations.length,
        errors: errors.length,
        warnings: result.issues.length - errors.length,
      },
    },
  };
};

const humanGate: StepFn = async (context) => {
  const { run, env } = context;
  if (run.draft === undefined) return missing("draft");
  const view = buildGateView(context);
  const decision = await env.ui.gate(view);
  switch (decision.action) {
    case "accept":
      if (!view.canAccept) return { status: "pause" };
      if (decision.draftHash !== undefined && decision.draftHash !== view.draftHash)
        return { status: "pause" };
      run.manifest.approvedHash = view.draftHash;
      await run.save();
      return { status: "ok" };
    case "reject":
      // The author starts a new attempt, so the observer gets its retry back.
      run.manifest.observerRetries = 0;
      return { status: "restart", from: decision.from, note: decision.note };
    case "edit": {
      const file = run.draftFile;
      if (file === undefined) return missing("draft");
      // Persist before opening an editor: even a crash during editing must not permit
      // the model to rewrite the author's version on the next run.
      run.manifest.recheck = true;
      run.manifest.approvedHash = null;
      await run.save();
      await env.ui.edit(file);
      await run.reloadDraft();
      await measureLength(context);
      return { status: "recheck" };
    }
    case "pause":
      return { status: "pause" };
  }
};

const commit: StepFn = async (context) => {
  const { run, env } = context;
  if (run.draft === undefined) return missing("draft");
  if (!run.delta) return missing("delta");
  const approved =
    run.manifest.draftHash !== null && run.manifest.approvedHash === run.manifest.draftHash;
  const problems = qualityProblems(context, approved);
  if (problems.length > 0)
    return {
      status: "failed",
      messageKey: "pipeline.commit.quality",
      vars: { problems: problems.join("\n") },
    };
  if (
    run.manifest.mode !== "autonomous" &&
    run.manifest.mode !== "import" &&
    (run.manifest.draftHash === null || run.manifest.approvedHash !== run.manifest.draftHash)
  )
    return { status: "failed", messageKey: "pipeline.commit.reviewRequired", vars: {} };
  if (run.manifest.settle?.ok !== true)
    return {
      status: "failed",
      messageKey: "pipeline.commit.unsettled",
      vars: { chapter: run.chapter },
    };
  run.manifest.qualityDecision = {
    draftHash: run.manifest.draftHash,
    requireEvidence: env.config.pipeline.requireEvidence,
    blockingIssues: env.config.pipeline.blockingIssues,
    requiredAuditDimensions: env.config.pipeline.requiredAuditDimensions,
    blockingCount: run.audit?.issues.filter((issue) => issue.severity === "blocking").length ?? 0,
    approved,
  };
  await run.save();
  const result = await commitChapter(
    env.paths,
    { number: run.chapter, text: run.draft, delta: run.delta, summaries: run.manifest.summaries },
    stateOptions(context),
  );
  if (!result.ok)
    return {
      status: "failed",
      messageKey: "pipeline.commit.rejected",
      vars: { chapter: run.chapter },
    };
  return {
    status: "ok",
    info: { messageKey: "pipeline.info.committed", vars: { chapter: run.chapter } },
  };
};

/** Code checks that run before the LLM audit is read: length, language, lexicons, … */
const deterministicAudit: Check = async (context) => {
  const { run, env } = context;
  const issues: AuditIssue[] = [];
  // The draft may have changed since length-check ran (revisions, hand edits).
  await measureLength(context);
  if (run.draft === undefined || run.draft.trim() === "") {
    issues.push({
      dimension: "length",
      severity: "blocking",
      evidence: "",
      location: null,
      suggestion: t("pipeline.check.emptyDraft"),
    });
    return issues;
  }
  const length = run.manifest.length;
  if (length && (length.value < length.min || length.value > length.max)) {
    const unit = t(`book.unit.${length.unit}`);
    issues.push({
      dimension: "length",
      severity: "major",
      evidence: `${length.value} ${unit}`,
      location: null,
      suggestion: t("pipeline.check.length", { min: length.min, max: length.max, unit }),
    });
  }
  const { language } = env.book;
  const last = env.state.lastChapter;
  const recent = await loadChapters(env.paths, last, last - env.checks.repetition.chapters + 1);
  issues.push(
    ...runTextChecks({
      text: run.draft,
      language,
      unit: resolveLengthUnit(language, env.book.lengthUnit),
      lexicon: await loadLexicon(env.root, language),
      recent,
      settings: env.checks,
    }),
  );
  return issues;
};

const hasBlockingIssues: Predicate = ({ run }) =>
  run.audit?.issues.some((issue) => issue.severity === "blocking") ?? false;

export const BUILTIN_STEPS: ReadonlyMap<string, StepFn> = new Map([
  ["compose", compose],
  ["length-check", lengthCheck],
  ["normalize", normalize],
  ["settle", settle],
  ["human-gate", humanGate],
  ["commit", commit],
]);

export const BUILTIN_PREDICATES: ReadonlyMap<string, Predicate> = new Map<string, Predicate>([
  ["hasBlockingIssues", hasBlockingIssues],
  ["hasIssues", ({ run }) => (run.audit?.issues.length ?? 0) > 0],
  /** The author approves each commit: assisted mode, and copilot mode (they wrote it). */
  ["modeIsAssisted", ({ env }) => env.book.mode === "assisted" || env.book.mode === "copilot"],
  /** The chapter ends an arc: its number is a multiple of `memory.arcLength`. */
  ["arcComplete", ({ env, run }) => run.chapter % env.config.memory.arcLength === 0],
  ["modeIsAutonomous", ({ env }) => env.book.mode === "autonomous"],
  [
    "lengthOutsideTarget",
    ({ run }) => {
      const length = run.manifest.length;
      return length !== null && (length.value < length.min || length.value > length.max);
    },
  ],
]);

export const BUILTIN_CHECKS: ReadonlyMap<string, Check> = new Map([
  ["deterministic-audit", deterministicAudit],
]);
