/** The pipeline's terminal face: progress lines and the human gate. */
import { createInterface, type Interface } from "node:readline/promises";
import { t } from "../i18n/index.ts";
import { openInEditor } from "../io/editor.ts";
import { diffStats } from "../pipeline/diff.ts";
import type { GateDecision, GateView } from "../pipeline/gate.ts";
import type { ProgressEvent, RunUI } from "../pipeline/types.ts";
import { printErrorLines } from "./output.ts";

export interface TerminalOptions {
  json: boolean;
  yes: boolean;
}

export function terminalRunUI(options: TerminalOptions): RunUI {
  return {
    progress(event) {
      if (options.json) return;
      const line = describeProgress(event);
      if (line !== undefined) printErrorLines([line]);
    },
    async gate(view) {
      // --yes answers yes to every question, also "accept this chapter?".
      if (options.yes) return view.canAccept ? { action: "accept" } : { action: "pause" };
      if (options.json || !process.stdin.isTTY) return { action: "pause" };
      return askGate(view);
    },
    edit: (file) => openInEditor(file),
  };
}

export function describeProgress(event: ProgressEvent): string | undefined {
  switch (event.type) {
    case "chapter":
      return t(event.resumed ? "cli.write.resumed" : "cli.write.chapter", {
        chapter: event.chapter,
      });
    case "start":
      return event.agent === undefined
        ? t("cli.write.start", { step: event.step })
        : t("cli.write.startAgent", { step: event.step, agent: event.agent });
    case "done":
      return event.info
        ? t("cli.write.done", { message: t(event.info.messageKey, event.info.vars) })
        : undefined;
    case "skipped":
      return event.reason === "not-selected"
        ? undefined
        : t(`cli.write.skipped.${event.reason}`, { step: event.step });
    case "fallback":
      return t("cli.write.fallback", {
        message: t(event.messageKey, event.vars),
        onFail: event.onFail,
      });
    case "warning":
      return t(event.messageKey, event.vars);
  }
}

/** The review screen, as lines. */
export function renderGate(view: GateView): string[] {
  const lines = ["", t("gate.title", { chapter: view.chapter })];
  if (view.length)
    lines.push(
      t("gate.length", {
        value: view.length.value,
        unit: t(`book.unit.${view.length.unit}`),
        min: view.length.min,
        max: view.length.max,
      }),
    );
  lines.push(t("gate.audit", view.counts));
  for (const issue of view.issues)
    lines.push(
      `  ${t("gate.issue", {
        severity: t(`gate.severity.${issue.severity}`),
        dimension: issue.dimension,
        evidence: issue.evidence,
        suggestion: issue.suggestion,
      })}`,
    );
  if (view.changes.length === 0) lines.push(t("gate.noChanges"));
  else lines.push(t("gate.changes"), ...view.changes.map((change) => `  ${change}`));
  if (view.problems.length > 0)
    lines.push(t("gate.problems"), ...view.problems.map((line) => `  ${line}`));
  if (view.warnings.length > 0)
    lines.push(t("gate.warnings"), ...view.warnings.map((line) => `  ${line}`));
  lines.push(t("gate.usage", { input: view.usage.input, output: view.usage.output }));
  if (view.diff) lines.push(t("gate.diff", diffStats(view.diff)));
  lines.push(t("gate.draft", { file: view.draftFile }), "");
  return lines;
}

async function askGate(view: GateView): Promise<GateDecision> {
  process.stdout.write(`${renderGate(view).join("\n")}\n`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (;;) {
      const options = [
        ...(view.canAccept ? [t("gate.option.accept")] : []),
        t("gate.option.reject"),
        t("gate.option.edit"),
        ...(view.diff ? [t("gate.option.diff")] : []),
        t("gate.option.pause"),
      ];
      if (!view.canAccept) process.stdout.write(`${t("gate.cannotAccept")}\n`);
      const choice = (await rl.question(`${options.join(" · ")}\n${t("gate.ask")} `)).trim();
      switch (choice) {
        case "a":
          if (view.canAccept) return { action: "accept" };
          break;
        case "r":
          return askReject(rl, view);
        case "e":
          return { action: "edit" };
        case "d":
          if (view.diff) {
            for (const line of view.diff)
              if (line.kind !== "same")
                process.stdout.write(`${line.kind === "added" ? "+" : "-"} ${line.text}\n`);
            continue;
          }
          break;
        case "p":
          return { action: "pause" };
        default:
          break;
      }
      process.stdout.write(`${t("gate.unknownChoice")}\n`);
    }
  } finally {
    rl.close();
  }
}

async function askReject(rl: Interface, view: GateView): Promise<GateDecision> {
  const fallback = view.steps.includes("draft") ? "draft" : (view.steps[0] ?? "draft");
  for (;;) {
    const answer = (
      await rl.question(
        `${t("gate.askStep", { steps: view.steps.join(", "), default: fallback })} `,
      )
    ).trim();
    const from = answer === "" ? fallback : answer;
    if (!view.steps.includes(from)) {
      process.stdout.write(`${t("gate.unknownStep", { steps: view.steps.join(", ") })}\n`);
      continue;
    }
    const note = (await rl.question(`${t("gate.askNote")} `)).trim();
    return { action: "reject", from, note: note === "" ? null : note };
  }
}
