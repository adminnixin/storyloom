/**
 * Runs an agent and stores what it produced. Where the result goes depends on the
 * agent's output, not on its name: text becomes a new draft, a ChapterIntent the plan,
 * an AuditReport an audit (with the step's `with:` checks merged in), an
 * ObserverOutput the state delta, and a ChapterSummary or ArcSummary the summaries
 * that the commit adds to the state.
 */
import { loadAgent, renderAgent, type AgentDefinition } from "../../agents/agent.ts";
import {
  arcSummarySchema,
  auditReportSchema,
  chapterIntentSchema,
  chapterSummarySchema,
  type AuditIssue,
} from "../../agents/schemas.ts";
import type { LLMCall } from "../../llm/service.ts";
import path from "node:path";
import { writeFileAtomic } from "../../io/fs.ts";
import { addUsage, type Usage } from "../../llm/types.ts";
import { observerOutputSchema } from "../../state/delta.ts";
import { arcRange } from "../../state/summaries.ts";
import type { StepContext, StepOutcome } from "../types.ts";
import { buildVars } from "../vars.ts";

export async function runAgentStep(context: StepContext, agentId: string): Promise<StepOutcome> {
  const { env, run, step } = context;
  const agent = await loadAgent(agentId, env.agents);
  const call = buildCall(agent, buildVars(context));

  if (agent.output.kind === "text") {
    const result = await env.llm.complete(call);
    recordUsage(context, result.usage);
    if (result.finishReason !== "stop") {
      await writeFileAtomic(path.join(run.dir, "incomplete-output.md"), result.text);
      return {
        status: "failed",
        messageKey: "pipeline.agent.incomplete",
        vars: { agent: agent.id, reason: result.finishReason },
      };
    }
    if (result.text.trim() === "")
      return { status: "failed", messageKey: "pipeline.agent.empty", vars: { agent: agent.id } };
    await run.addDraft(result.text);
    await addCheckAudit(context);
    return {
      status: "ok",
      info: { messageKey: "pipeline.info.draft", vars: { file: run.manifest.drafts.at(-1) ?? "" } },
    };
  }

  switch (agent.output.schema) {
    case "ChapterIntent": {
      const { value, result } = await env.llm.completeJson(call, chapterIntentSchema, {
        name: "ChapterIntent",
      });
      recordUsage(context, result.usage);
      await run.setIntent(value);
      await addCheckAudit(context);
      return {
        status: "ok",
        info: { messageKey: "pipeline.info.intent", vars: { beats: value.beats.length } },
      };
    }
    case "AuditReport": {
      const { value, result } = await env.llm.completeJson(call, auditReportSchema, {
        name: "AuditReport",
      });
      recordUsage(context, result.usage);
      const issues = [...(await runChecks(context)), ...value.issues];
      await run.addAudit({ issues, summary: value.summary });
      return { status: "ok", info: auditInfo(issues) };
    }
    case "ObserverOutput": {
      const { value, result } = await env.llm.completeJson(call, observerOutputSchema, {
        name: "ObserverOutput",
      });
      recordUsage(context, result.usage);
      await run.setDelta(value.operations);
      await addCheckAudit(context);
      return {
        status: "ok",
        info: { messageKey: "pipeline.info.delta", vars: { count: value.operations.length } },
      };
    }
    case "ChapterSummary": {
      const { value, result } = await env.llm.completeJson(call, chapterSummarySchema, {
        name: "ChapterSummary",
      });
      recordUsage(context, result.usage);
      const summary = value.summary.trim();
      if (summary === "")
        return { status: "failed", messageKey: "pipeline.agent.empty", vars: { agent: agent.id } };
      await run.setChapterSummary(summary);
      await addCheckAudit(context);
      return { status: "ok", info: { messageKey: "pipeline.info.summary", vars: {} } };
    }
    case "ArcSummary": {
      const { value, result } = await env.llm.completeJson(call, arcSummarySchema, {
        name: "ArcSummary",
      });
      recordUsage(context, result.usage);
      const summary = value.summary.trim();
      const book = value.book.trim();
      if (summary === "" || book === "")
        return { status: "failed", messageKey: "pipeline.agent.empty", vars: { agent: agent.id } };
      const title = value.title?.trim() || null;
      await run.setArcSummary({ title, summary, book });
      await addCheckAudit(context);
      const { from, to } = arcRange(env.state.summaries, run.chapter);
      return { status: "ok", info: { messageKey: "pipeline.info.arcSummary", vars: { from, to } } };
    }
    case "ArchitectOutput":
      return {
        status: "failed",
        messageKey: "pipeline.agent.notInPipeline",
        vars: { agent: agent.id, step: step.id },
      };
  }
}

/** The LLM request for an agent: its rendered prompt plus its own settings. */
export function buildCall(
  agent: AgentDefinition,
  vars: Readonly<Record<string, unknown>>,
): LLMCall {
  const prompt = renderAgent(agent, vars);
  return {
    agent: agent.id,
    route: agent.route,
    ...(prompt.system ? { system: prompt.system } : {}),
    messages: [{ role: "user", content: prompt.user }],
    ...(agent.temperature === undefined ? {} : { temperature: agent.temperature }),
    ...(agent.maxOutputTokens === undefined ? {} : { maxOutputTokens: agent.maxOutputTokens }),
    ...(agent.reasoningEffort === undefined ? {} : { reasoningEffort: agent.reasoningEffort }),
    stream: agent.stream,
  };
}

/** Runs the step's `with:` code checks. */
export async function runChecks(context: StepContext): Promise<AuditIssue[]> {
  const issues: AuditIssue[] = [];
  for (const name of context.step.with) {
    const check = context.env.registry.checks.get(name);
    if (check) issues.push(...(await check(context)));
  }
  return issues;
}

/** For steps other than audits, `with:` checks are stored as an audit of their own. */
async function addCheckAudit(context: StepContext): Promise<void> {
  if (context.step.with.length === 0) return;
  const issues = await runChecks(context);
  if (issues.length > 0) await context.run.addAudit({ issues, summary: null });
}

export function auditInfo(issues: readonly AuditIssue[]): {
  messageKey: string;
  vars: Record<string, number>;
} {
  const count = (severity: AuditIssue["severity"]) =>
    issues.filter((issue) => issue.severity === severity).length;
  return {
    messageKey: "pipeline.info.audit",
    vars: { blocking: count("blocking"), major: count("major"), minor: count("minor") },
  };
}

function recordUsage(context: StepContext, usage: Usage | undefined): void {
  const total = addUsage(context.run.manifest.usage, usage);
  if (total) context.run.manifest.usage = total;
}
