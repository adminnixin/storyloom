/**
 * Runs the chapter pipeline for the next chapter of a book, under the book lock.
 *
 * The run's progress is saved after every step (runs/<n>/run.json), so a run that stopped —
 * waiting for approval, after an error, or because the computer went off — continues
 * where it was. A chapter is done only when the commit step has moved its files into place.
 */
import path from "node:path";
import { loadAgent, type AgentSearch } from "../agents/agent.ts";
import { loadBible } from "../book/bible.ts";
import { pendingImport, ImportError } from "../book/import.ts";
import {
  chapterFile,
  chapterNumberName,
  draftFile,
  runDir,
  type BookPaths,
} from "../book/paths.ts";
import type { BookConfig } from "../book/schema.ts";
import type { StoryloomConfig } from "../config/schema.ts";
import { previousChapter } from "../context/compose.ts";
import type { MessageVars } from "../i18n/index.ts";
import { resolveLengthUnit } from "../i18n/segment.ts";
import { movePath, pathExists, readTextFileIfExists } from "../io/fs.ts";
import { withLock } from "../io/lock.ts";
import { contentHash } from "../io/hash.ts";
import type { LLMService } from "../llm/service.ts";
import { StructuredOutputError } from "../llm/structured.ts";
import { loadState, recoverBook } from "../state/store.ts";
import { loadAuditSettings } from "./audits.ts";
import { authorDraft, authorText, retireDraft } from "./copilot.ts";
import { loadPipeline, type PipelineStep } from "./definition.ts";
import { Run, type ArtifactKind, type RunStatus } from "./run.ts";
import { runAgentStep } from "./steps/agent.ts";
import type { Registry, RunEnv, RunUI, StepContext, StepKind, StepOutcome } from "./types.ts";

export interface RunSetup {
  root: string;
  config: StoryloomConfig;
  paths: BookPaths;
  book: BookConfig;
  registry: Registry;
  ui: RunUI;
  /** The LLM service for a chapter (each chapter traces into its own run folder). */
  llmFor: (chapter: number) => LLMService;
  now?: () => Date;
}

export interface RunOptions {
  /** A one-off direction for this chapter, for the planner and writer. */
  note?: string;
  /** Run only these steps (by id), ignoring their conditions, then stop. */
  only?: readonly string[];
  /** Discard an unfinished run of the chapter (it goes to .trash/) and start over. */
  restart?: boolean;
  /**
   * Importing a manuscript: the chapter is already written (in drafts/), so only the steps
   * that read it run: extract, settle, summaries and commit. No plan, audit or review.
   */
  importId?: string;
}

export interface RunResult {
  chapter: number;
  status: RunStatus;
  run: Run;
  error?: { messageKey: string; vars: MessageVars };
  /** The chapter file, once committed. */
  file?: string;
  /** Copilot mode: the file the author should write the chapter in. */
  draft?: string;
}

/** What an import leaves out: the chapter exists, so there is nothing to plan or review. */
const IMPORT_SKIPS: ReadonlySet<StepKind> = new Set(["plan", "compose", "length", "audit", "gate"]);

/** The steps that run again after the author edited the chapter by hand. */
const RECHECK_KINDS: ReadonlySet<StepKind> = new Set([
  "audit",
  "observe",
  "summarize",
  "rollup",
  "settle",
  "gate",
  "commit",
]);

/** What each kind of step produces, to know what a restart must forget. */
const PRODUCES: Partial<Record<StepKind, ArtifactKind[]>> = {
  plan: ["intent"],
  compose: ["context"],
  text: ["drafts"],
  audit: ["audits"],
  observe: ["delta"],
  settle: ["settle"],
  summarize: ["summary"],
  rollup: ["arc"],
};

const RUN_STEP_KINDS: Readonly<Record<string, StepKind>> = {
  compose: "compose",
  "length-check": "length",
  normalize: "text",
  settle: "settle",
  "human-gate": "gate",
  commit: "commit",
};

export function runNextChapter(setup: RunSetup, options: RunOptions = {}): Promise<RunResult> {
  const { paths } = setup;
  return withLock(paths.lock, async () => {
    await recoverBook(paths);
    const now = setup.now ?? (() => new Date());
    const state = await loadState(paths.state);
    const chapter = state.lastChapter + 1;
    const importing = await pendingImport(paths);
    if (options.importId !== undefined) {
      if (
        !importing ||
        importing.id !== options.importId ||
        chapter < importing.first ||
        chapter > importing.last
      )
        throw new ImportError("book.import.conflict");
    } else if (importing) throw new ImportError("book.import.inProgress");

    if (options.restart && (await pathExists(runDir(paths, chapter)))) {
      await movePath(
        runDir(paths, chapter),
        path.join(paths.trash, `run-${stamp(now())}-${chapterNumberName(chapter)}`),
      );
    }
    const run = await Run.open(paths, chapter, now);
    // A run marked committed for a chapter the state does not have (after a rollback or a
    // hand edit) is stale: start that chapter fresh.
    if (run.manifest.status === "committed") {
      await movePath(
        runDir(paths, chapter),
        path.join(paths.trash, `run-${stamp(now())}-${chapterNumberName(chapter)}`),
      );
      return runFresh();
    }
    return execute(run);

    async function runFresh(): Promise<RunResult> {
      return execute(await Run.open(paths, chapter, now));
    }

    async function execute(current: Run): Promise<RunResult> {
      const importId = options.importId ?? null;
      if (
        (current.manifest.mode !== null && current.manifest.importId !== importId) ||
        (importId !== null && current.manifest.mode === null && current.manifest.history.length > 0)
      )
        throw new ImportError("book.import.conflict");
      current.manifest.mode ??= importId === null ? setup.book.mode : "import";
      current.manifest.importId = importId;
      await current.save();
      const pipeline = await loadPipeline(setup.root, setup.config, setup.registry);
      const agents: AgentSearch = {
        bookDir: paths.dir,
        projectRoot: setup.root,
        promptsLocale: setup.config.prompts.locale,
      };
      const kinds = await stepKinds(pipeline, agents);
      const unit = resolveLengthUnit(setup.book.language, setup.book.lengthUnit);
      const previousText = await readTextFileIfExists(chapterFile(paths, chapter - 1));
      const audits = await loadAuditSettings(setup.root);
      const env: RunEnv = {
        root: setup.root,
        config: setup.config,
        paths,
        book: {
          ...setup.book,
          mode: current.manifest.mode === "import" ? "copilot" : current.manifest.mode,
        },
        llm: setup.llmFor(chapter),
        agents,
        ui: setup.ui,
        registry: setup.registry,
        pipeline,
        dimensions: audits.dimensions,
        checks: audits.checks,
        bible: await loadBible(paths),
        state,
        previous: previousChapter(chapter, previousText, unit, setup.book.language),
        kinds,
        now,
      };
      return runSteps(env, current, options);
    }
  });
}

async function runSteps(env: RunEnv, run: Run, options: RunOptions): Promise<RunResult> {
  const { pipeline } = env;
  const indexOf = (id: string) => pipeline.findIndex((step) => step.id === id);
  const kindOf = (step: PipelineStep): StepKind => env.kinds.get(step.id) ?? "other";
  const result = (status: RunStatus, error?: RunResult["error"]): RunResult => ({
    chapter: run.chapter,
    status,
    run,
    ...(error ? { error } : {}),
    ...(status === "committed" ? { file: chapterFile(env.paths, run.chapter) } : {}),
  });

  let selected = options.only ? new Set(options.only) : undefined;
  const selectedIndexes = options.only?.map(indexOf).filter((index) => index >= 0) ?? [];
  const lastSelected = selectedIndexes.length > 0 ? Math.max(...selectedIndexes) : -1;
  const firstSelected = selectedIndexes.length > 0 ? Math.min(...selectedIndexes) : -1;

  if (selected && selectedIndexes.length === 0) {
    const error = {
      messageKey: "pipeline.error.unknownStep",
      vars: { step: [...selected].join(", ") },
    };
    return result(run.manifest.status, error);
  }
  env.ui.progress({
    type: "chapter",
    chapter: run.chapter,
    resumed: run.manifest.history.length > 0,
  });
  if (options.note) run.manifest.notes.push(options.note);

  let index = run.manifest.cursor;
  if (selected) {
    // Running single steps means redoing them: forget what they and later steps made.
    run.reset(producedFrom(pipeline, firstSelected, kindOf));
    index = firstSelected;
  }
  await run.setStatus("running");

  let committed = false;
  // Copilot mode and imports: the first text step takes the author's draft; later ones
  // would rewrite it.
  const importing = run.manifest.mode === "import";
  const copilot = env.book.mode === "copilot" || importing;
  const draftingIndex = pipeline.findIndex((step) => kindOf(step) === "text");
  const recheckIndex = pipeline.findIndex(
    (step) =>
      RECHECK_KINDS.has(kindOf(step)) && kindOf(step) !== "gate" && kindOf(step) !== "commit",
  );

  async function invalidateDraft(): Promise<void> {
    run.reset(new Set<ArtifactKind>(["audits", "delta", "settle", "summary", "arc"]));
    run.manifest.recheck = true;
    run.manifest.draftHash = contentHash(run.draft);
    run.manifest.observerRetries = 0;
    run.manifest.feedback = [];
    run.manifest.length = null;
    run.manifest.cursor = recheckIndex === -1 ? 0 : recheckIndex;
    await run.save();
    selected = undefined;
    index = run.manifest.cursor;
  }

  /** Detect edits after a pause, or while an asynchronous step/gate was running. */
  async function refreshDraft(): Promise<RunResult | undefined> {
    if (run.draft === undefined) return undefined;
    if (copilot) {
      const file = draftFile(env.paths, run.chapter);
      const source = await readTextFileIfExists(file);
      if (contentHash(source) !== run.manifest.sourceHash || run.manifest.sourceHash === null) {
        if (authorText(source ?? "") === "") {
          run.reset(
            new Set<ArtifactKind>(["drafts", "audits", "delta", "settle", "summary", "arc"]),
          );
          run.manifest.recheck = false;
          run.manifest.cursor = Math.max(0, draftingIndex);
          await run.setStatus("awaiting-author");
          return { ...result("awaiting-author"), draft: file };
        }
        run.manifest.sourceHash = contentHash(source);
        await run.addDraft(authorText(source ?? ""));
        await invalidateDraft();
      }
    }
    await run.reloadDraft();
    if (contentHash(run.draft) !== run.manifest.draftHash) await invalidateDraft();
    return undefined;
  }

  while (index < pipeline.length) {
    const waiting = await refreshDraft();
    if (waiting) return waiting;
    const step = pipeline[index];
    if (!step) break;
    if (selected) {
      if (index > lastSelected) break;
      if (!selected.has(step.id)) {
        index++;
        continue;
      }
    }
    run.manifest.cursor = index;
    await run.save();
    const context: StepContext = { env, run, step };
    const kind = kindOf(step);

    if (run.manifest.recheck) {
      if (!RECHECK_KINDS.has(kind)) {
        env.ui.progress({ type: "skipped", step: step.id, reason: "recheck" });
        index++;
        continue;
      }
    }
    if (importing && IMPORT_SKIPS.has(kind)) {
      env.ui.progress({ type: "skipped", step: step.id, reason: "import" });
      run.log(step.id, "skipped");
      index++;
      continue;
    }
    if (!selected) {
      if (step.when !== undefined && env.registry.predicates.get(step.when)?.(context) !== true) {
        env.ui.progress({ type: "skipped", step: step.id, reason: "condition" });
        run.log(step.id, "skipped");
        index++;
        continue;
      }
      if (
        step.loop &&
        (run.manifest.loops[step.id] ?? 0) >= (step.loop.max ?? env.config.pipeline.maxRevisions)
      ) {
        env.ui.progress({ type: "skipped", step: step.id, reason: "limit" });
        run.log(step.id, "limit");
        index++;
        continue;
      }
    }

    const authorWrites = copilot && kind === "text";
    if (authorWrites && index !== draftingIndex) {
      env.ui.progress({ type: "skipped", step: step.id, reason: "copilot" });
      run.log(step.id, "skipped");
      index++;
      continue;
    }

    env.ui.progress({ type: "start", step: step.id, agent: authorWrites ? undefined : step.agent });
    let outcome: StepOutcome;
    try {
      outcome = authorWrites ? await authorDraft(context) : await runStep(context);
    } catch (error) {
      if (error instanceof StructuredOutputError)
        await run.saveFailure(step.id, { attempts: error.attempts });
      run.log(step.id, "error");
      await run.setStatus("failed", {
        messageKey: "pipeline.error.step",
        vars: { step: step.id, detail: error instanceof Error ? error.message : String(error) },
      });
      throw error;
    }
    run.log(step.id, outcome.status);

    switch (outcome.status) {
      case "ok":
        env.ui.progress({
          type: "done",
          step: step.id,
          ...(outcome.info ? { info: outcome.info } : {}),
        });
        if (kind === "commit") {
          committed = true;
          if (copilot) await retireDraft(context, stamp(env.now()));
        }
        if (step.loop && !selected) {
          run.manifest.loops[step.id] = (run.manifest.loops[step.id] ?? 0) + 1;
          index = indexOf(step.loop.backTo);
        } else {
          index++;
        }
        break;
      case "failed": {
        // The fallback (the normalizer) would rewrite the author's text; the audit reports it.
        if ((copilot || run.manifest.recheck) && step.onFail !== undefined) {
          env.ui.progress({ type: "skipped", step: step.onFail, reason: "copilot" });
          index++;
          break;
        }
        const fallback =
          step.onFail === undefined ? undefined : env.registry.steps.get(step.onFail);
        if (step.onFail !== undefined && fallback) {
          env.ui.progress({
            type: "fallback",
            step: step.id,
            onFail: step.onFail,
            messageKey: outcome.messageKey,
            vars: outcome.vars,
          });
          const second = await fallback(context);
          run.log(step.onFail, second.status);
          if (second.status === "failed") {
            await run.setStatus("failed", { messageKey: second.messageKey, vars: second.vars });
            return result("failed", { messageKey: second.messageKey, vars: second.vars });
          }
          index++;
          break;
        }
        await run.setStatus("failed", { messageKey: outcome.messageKey, vars: outcome.vars });
        return result("failed", { messageKey: outcome.messageKey, vars: outcome.vars });
      }
      case "pause":
        await run.setStatus("awaiting-approval");
        return result("awaiting-approval");
      case "await-author":
        await run.setStatus("awaiting-author");
        return { ...result("awaiting-author"), draft: outcome.file };
      case "restart": {
        const target = indexOf(outcome.from);
        if (target === -1) {
          const error = { messageKey: "pipeline.error.unknownStep", vars: { step: outcome.from } };
          await run.setStatus("failed", error);
          return result("failed", error);
        }
        if (outcome.note) run.manifest.notes.push(outcome.note);
        const artifacts = producedFrom(pipeline, target, kindOf);
        if (artifacts.has("drafts")) run.manifest.recheck = false;
        run.reset(artifacts);
        index = target;
        break;
      }
      case "recheck": {
        await invalidateDraft();
        break;
      }
    }
  }

  if (selected) {
    run.manifest.cursor = Math.max(lastSelected + 1, 0);
    await run.setStatus("running");
    return result("running");
  }
  run.manifest.cursor = pipeline.length;
  const status: RunStatus = committed ? "committed" : "done";
  await run.setStatus(status);
  return result(status);
}

/** A time stamp that is safe in a file name: 2026-10-19T08-30-00Z. */
function stamp(date: Date): string {
  return date
    .toISOString()
    .replace(/\.\d+Z$/u, "Z")
    .replaceAll(":", "-");
}

async function runStep(context: StepContext): Promise<StepOutcome> {
  const { step, env } = context;
  if (step.agent !== undefined) return runAgentStep(context, step.agent);
  const fn = step.run === undefined ? undefined : env.registry.steps.get(step.run);
  if (!fn)
    return {
      status: "failed",
      messageKey: "pipeline.error.unknownStep",
      vars: { step: step.run ?? step.id },
    };
  return fn(context);
}

/** Artifacts made by the steps at or after `from`. */
function producedFrom(
  pipeline: readonly PipelineStep[],
  from: number,
  kindOf: (step: PipelineStep) => StepKind,
): Set<ArtifactKind> {
  const kinds = new Set<ArtifactKind>();
  for (const step of pipeline.slice(Math.max(0, from)))
    for (const kind of PRODUCES[kindOf(step)] ?? []) kinds.add(kind);
  if (kinds.has("drafts"))
    for (const kind of ["audits", "delta", "settle", "summary", "arc"] as const) kinds.add(kind);
  if (kinds.has("delta")) kinds.add("settle");
  return kinds;
}

/** Loads every agent once (so a broken agent file fails before any LLM call) and classifies steps. */
async function stepKinds(
  pipeline: readonly PipelineStep[],
  agents: AgentSearch,
): Promise<Map<string, StepKind>> {
  const kinds = new Map<string, StepKind>();
  for (const step of pipeline) {
    if (step.agent !== undefined) {
      const agent = await loadAgent(step.agent, agents);
      const kind: StepKind =
        agent.output.kind === "text"
          ? "text"
          : agent.output.schema === "ChapterIntent"
            ? "plan"
            : agent.output.schema === "AuditReport"
              ? "audit"
              : agent.output.schema === "ObserverOutput"
                ? "observe"
                : agent.output.schema === "ChapterSummary"
                  ? "summarize"
                  : agent.output.schema === "ArcSummary"
                    ? "rollup"
                    : "other";
      kinds.set(step.id, kind);
    } else {
      kinds.set(step.id, RUN_STEP_KINDS[step.run ?? ""] ?? "other");
    }
  }
  return kinds;
}
