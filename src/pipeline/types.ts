import type { AgentSearch } from "../agents/agent.ts";
import type { AuditIssue } from "../agents/schemas.ts";
import type { CheckSettings } from "../audit/settings.ts";
import type { Bible } from "../book/bible.ts";
import type { BookPaths } from "../book/paths.ts";
import type { BookConfig } from "../book/schema.ts";
import type { StoryloomConfig } from "../config/schema.ts";
import type { MessageVars } from "../i18n/index.ts";
import type { LLMService } from "../llm/service.ts";
import type { StoryState } from "../state/schema.ts";
import type { PipelineStep } from "./definition.ts";
import type { GateDecision, GateView } from "./gate.ts";
import type { Run } from "./run.ts";

/** What a step reports back to the runner. */
export type StepOutcome =
  | { status: "ok"; info?: { messageKey: string; vars: MessageVars } }
  | { status: "failed"; messageKey: string; vars: MessageVars }
  /** Stop here and keep the run, e.g. waiting for the author's approval. */
  | { status: "pause" }
  /** Copilot mode: stop until the author has written the chapter in `file`. */
  | { status: "await-author"; file: string }
  /** Go back to step `from` (the author rejected the chapter, or the observer must retry). */
  | { status: "restart"; from: string; note: string | null }
  /** The chapter was edited by hand: audit, extract and settle it again, then come back. */
  | { status: "recheck" };

export interface StepContext {
  env: RunEnv;
  run: Run;
  step: PipelineStep;
}

export type StepFn = (context: StepContext) => Promise<StepOutcome>;
export type Predicate = (context: StepContext) => boolean;
export type Check = (context: StepContext) => AuditIssue[] | Promise<AuditIssue[]>;

/** Named code steps, conditions and checks that pipeline.yaml may refer to. */
export interface Registry {
  steps: Map<string, StepFn>;
  predicates: Map<string, Predicate>;
  checks: Map<string, Check>;
}

export interface AuditDimension {
  id: string;
  description: string;
}

export type ProgressEvent =
  | { type: "chapter"; chapter: number; resumed: boolean }
  | { type: "start"; step: string; agent: string | undefined }
  | { type: "done"; step: string; info?: { messageKey: string; vars: MessageVars } }
  | {
      type: "skipped";
      step: string;
      reason: "condition" | "limit" | "recheck" | "not-selected" | "copilot" | "import";
    }
  | { type: "fallback"; step: string; onFail: string; messageKey: string; vars: MessageVars }
  | { type: "warning"; messageKey: string; vars: MessageVars };

/** How the runner talks to the person (terminal, tests, a future Studio). */
export interface RunUI {
  progress(event: ProgressEvent): void;
  gate(view: GateView): Promise<GateDecision>;
  /** Opens a file in the author's editor; resolves with the exit code. */
  edit(file: string): Promise<number>;
}

/** Everything a run needs that does not change while it runs. */
export interface RunEnv {
  root: string;
  config: StoryloomConfig;
  paths: BookPaths;
  book: BookConfig;
  llm: LLMService;
  agents: AgentSearch;
  ui: RunUI;
  registry: Registry;
  pipeline: PipelineStep[];
  dimensions: AuditDimension[];
  /** Settings of the code checks (`checks:` in audits/*.yaml). */
  checks: CheckSettings;
  bible: Bible;
  /** The state before this chapter. */
  state: StoryState;
  /** The end of the previous chapter, as a list of 0 or 1 items. */
  previous: { number: number; tail: string }[];
  /** What each step produces, by step id (see runner.ts). */
  kinds: ReadonlyMap<string, StepKind>;
  now: () => Date;
}

/** What a step is, judged by its agent's output or its code step's name. */
export type StepKind =
  | "plan"
  | "text"
  | "audit"
  | "observe"
  | "summarize"
  | "rollup"
  | "compose"
  | "length"
  | "settle"
  | "gate"
  | "commit"
  | "other";
