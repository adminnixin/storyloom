/** What the human gate shows and what the author can decide there. */
import type { AuditIssue } from "../agents/schemas.ts";
import type { Usage } from "../llm/types.ts";
import { formatStateIssue } from "../state/issues.ts";
import { describeDelta } from "./changes.ts";
import { diffLines, type DiffLine } from "./diff.ts";
import type { RunManifest } from "./run.ts";
import type { StepContext } from "./types.ts";
import { qualityProblems } from "./quality.ts";

export interface GateView {
  chapter: number;
  length: RunManifest["length"];
  issues: AuditIssue[];
  counts: { blocking: number; major: number; minor: number };
  /** The state changes about to be applied, in plain words. */
  changes: string[];
  /** Errors in the state changes; while there are any, the chapter cannot be accepted. */
  problems: string[];
  warnings: string[];
  usage: Usage;
  /** First draft → current draft; null when there was only one version. */
  diff: DiffLine[] | null;
  draftFile: string;
  /** The exact draft version this review and any acceptance refer to. */
  draftHash: string | null;
  canAccept: boolean;
  /** Steps the author can go back to when rejecting. */
  steps: string[];
}

export type GateDecision =
  | { action: "accept"; draftHash?: string | null }
  | { action: "reject"; from: string; note: string | null }
  | { action: "edit" }
  | { action: "pause" };

export function buildGateView(context: StepContext): GateView {
  const { run, env } = context;
  const issues = run.audit?.issues ?? [];
  const count = (severity: AuditIssue["severity"]) =>
    issues.filter((issue) => issue.severity === severity).length;
  const settle = run.manifest.settle;
  const problems = (settle?.issues ?? [])
    .filter((issue) => issue.severity === "error")
    .map(formatStateIssue);
  problems.push(...qualityProblems(context, true));
  const warnings = (settle?.issues ?? [])
    .filter((issue) => issue.severity === "warning")
    .map(formatStateIssue);
  const first = run.drafts[0];
  const current = run.draft ?? "";
  const gateIndex = env.pipeline.findIndex((step) => step.id === context.step.id);
  return {
    chapter: run.chapter,
    length: run.manifest.length,
    issues,
    counts: { blocking: count("blocking"), major: count("major"), minor: count("minor") },
    changes: run.delta ? describeDelta(run.delta, env.state) : [],
    problems,
    warnings,
    usage: run.manifest.usage,
    diff: first !== undefined && run.drafts.length > 1 ? diffLines(first, current) : null,
    draftFile: run.draftFile ?? "",
    draftHash: run.manifest.draftHash,
    canAccept: settle?.ok === true && run.draft !== undefined && problems.length === 0,
    steps: env.pipeline.slice(0, Math.max(0, gateIndex)).map((step) => step.id),
  };
}
