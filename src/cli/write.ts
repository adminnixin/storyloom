import path from "node:path";
import type { Command } from "commander";
import { t } from "../i18n/index.ts";
import { LLMError } from "../llm/errors.ts";
import { createRegistry } from "../pipeline/registry.ts";
import { runNextChapter, type RunResult, type RunSetup } from "../pipeline/runner.ts";
import { loadState, planRollback, rollback, RollbackError } from "../state/store.ts";
import { reportKnownError, requireBook, stateOptions, type BookContext } from "./context.ts";
import { createLLMFactory } from "./llm.ts";
import { describeLLMError, fail, printErrorLines, printJson, printLines } from "./output.ts";
import { canConfirm, terminalConfirm } from "./prompt.ts";
import { terminalRunUI } from "./run-ui.ts";

/** The single-step commands and the pipeline steps (default ids) each one runs. */
const STEP_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  plan: ["plan"],
  draft: ["compose", "draft", "length"],
  audit: ["audit"],
  revise: ["revise"],
  extract: ["extract", "settle"],
};

export async function setupFor(context: BookContext): Promise<RunSetup> {
  const { json, yes } = context.options;
  const ui = terminalRunUI({ json, yes });
  return {
    root: context.root,
    config: context.config,
    paths: context.paths,
    book: context.book,
    registry: await createRegistry(context.root, context.config, (key, vars) =>
      ui.progress({ type: "warning", messageKey: key, vars }),
    ),
    ui,
    llmFor: await createLLMFactory(context, json),
  };
}

export function registerWrite(program: Command): void {
  const write = program.command("write").description(t("cli.write.description"));
  write
    .command("next")
    .description(t("cli.write.next.description"))
    .option("--count <n>", t("cli.write.option.count"), "1")
    .option("--note <text>", t("cli.write.option.note"))
    .option("--restart", t("cli.write.option.restart"))
    .action(
      async (flags: { count: string; note?: string; restart?: boolean }, command: Command) => {
        const context = await requireBook(command, "write next");
        if (!context) return;
        const { json } = context.options;
        if (!/^\d+$/u.test(flags.count) || Number(flags.count) < 1) {
          fail(json, "write next", [t("cli.error.count")]);
          return;
        }
        const results: RunResult[] = [];
        try {
          const setup = await setupFor(context);
          for (let index = 0; index < Number(flags.count); index++) {
            const result = await runNextChapter(setup, {
              ...(index === 0 && flags.note ? { note: flags.note } : {}),
              ...(index === 0 && flags.restart ? { restart: true } : {}),
            });
            results.push(result);
            if (result.status !== "committed") break;
          }
        } catch (error) {
          reportRunError(error, context, json, "write next");
          return;
        }
        report(results, json, "write next");
      },
    );

  for (const [name, steps] of Object.entries(STEP_COMMANDS)) {
    program
      .command(name)
      .description(t(`cli.step.description.${name}`))
      .argument("[chapter]", t("cli.step.argument"))
      .action(async (chapter: string | undefined, _flags: unknown, command: Command) => {
        const context = await requireBook(command, name);
        if (!context) return;
        const { json } = context.options;
        try {
          const next = (await loadState(context.paths.state)).lastChapter + 1;
          if (chapter !== undefined && Number(chapter) !== next) {
            fail(json, name, [t("cli.step.onlyNext", { next, chapter })]);
            return;
          }
          const result = await runNextChapter(await setupFor(context), { only: steps });
          if (result.error) {
            fail(json, name, [t(result.error.messageKey, result.error.vars)]);
            return;
          }
          if (json)
            printJson({
              ok: true,
              command: name,
              chapter: result.chapter,
              status: result.status,
              run: result.run.dir,
            });
          else
            printLines([t("cli.step.done", { dir: path.relative(process.cwd(), result.run.dir) })]);
        } catch (error) {
          reportRunError(error, context, json, name);
        }
      });
  }

  program
    .command("rewrite")
    .description(t("cli.rewrite.description"))
    .argument("<n>", t("cli.rewrite.argument"))
    .action(async (value: string, _flags: unknown, command: Command) => {
      const context = await requireBook(command, "rewrite");
      if (!context) return;
      const { json, yes } = context.options;
      if (!/^\d+$/u.test(value) || Number(value) < 1) {
        fail(json, "rewrite", [t("cli.rollback.badChapter", { value })]);
        return;
      }
      const chapter = Number(value);
      try {
        const plan = await planRollback(context.paths, chapter);
        const list = (numbers: number[]) =>
          numbers.length > 0 ? numbers.join(", ") : t("cli.list.none");
        const summary = [
          t("cli.rollback.plan", { chapter, last: plan.lastChapter }),
          t("cli.rollback.moves", {
            chapters: list(plan.chapters),
            runs: list(plan.runs),
            snapshots: list(plan.snapshots),
          }),
        ];
        if (!canConfirm(yes) || (json && !yes)) {
          fail(json, "rewrite", [...summary, t("cli.confirm.needYes")]);
          return;
        }
        if (!json) printErrorLines(summary);
        if (!(await terminalConfirm(yes)(t("cli.rewrite.confirm", { chapter })))) {
          printLines([t("cli.rollback.cancelled")]);
          return;
        }
        await rollback(context.paths, chapter, stateOptions(context));
        const result = await runNextChapter(await setupFor(context));
        report([result], json, "rewrite");
      } catch (error) {
        if (error instanceof RollbackError) {
          fail(json, "rewrite", [
            t("cli.rollback.noSnapshot", { chapter: error.chapter, snapshots: t("cli.list.none") }),
          ]);
          return;
        }
        reportRunError(error, context, json, "rewrite");
      }
    });
}

export function report(results: readonly RunResult[], json: boolean, name: string): void {
  const last = results.at(-1);
  if (json) {
    printJson({
      ok: last?.status === "committed" || last?.status === "done",
      command: name,
      chapters: results.map((r) => ({
        chapter: r.chapter,
        status: r.status,
        ...(r.file ? { file: r.file } : {}),
        ...(r.draft ? { draft: r.draft } : {}),
        run: r.run.dir,
        ...(r.error ? { error: t(r.error.messageKey, r.error.vars) } : {}),
      })),
    });
    if (last && last.status !== "committed" && last.status !== "done")
      process.exitCode = last.status === "failed" ? 1 : 0;
    return;
  }
  const lines: string[] = [];
  for (const result of results) {
    const dir = path.relative(process.cwd(), result.run.dir);
    switch (result.status) {
      case "committed":
        lines.push(
          t("cli.write.committed", {
            chapter: result.chapter,
            file: path.relative(process.cwd(), result.file ?? ""),
          }),
        );
        break;
      case "awaiting-approval":
        lines.push(
          t("cli.write.awaiting", { chapter: result.chapter }),
          t("cli.write.resumeHint", { dir }),
        );
        break;
      case "awaiting-author":
        lines.push(
          t("cli.write.awaitingAuthor", {
            chapter: result.chapter,
            file: path.relative(process.cwd(), result.draft ?? ""),
          }),
        );
        break;
      case "failed":
        lines.push(
          t("cli.write.failed", {
            chapter: result.chapter,
            message: result.error ? t(result.error.messageKey, result.error.vars) : "",
          }),
          t("cli.write.resumeHint", { dir }),
        );
        process.exitCode = 1;
        break;
      case "done":
        lines.push(t("cli.write.noCommit", { chapter: result.chapter }));
        break;
      case "running":
        lines.push(t("cli.step.done", { dir }));
        break;
    }
  }
  printLines(lines);
}

export function reportRunError(
  error: unknown,
  context: BookContext,
  json: boolean,
  name: string,
): void {
  if (error instanceof LLMError) {
    fail(json, name, [
      describeLLMError(error),
      t("cli.write.resumeHint", { dir: path.relative(process.cwd(), context.paths.runs) }),
    ]);
    return;
  }
  if (!reportKnownError(error, json, name)) throw error;
}
