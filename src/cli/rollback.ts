import type { Command } from "commander";
import { t } from "../i18n/index.ts";
import { listSnapshots, planRollback, rollback, RollbackError } from "../state/store.ts";
import { reportKnownError, requireBook, stateOptions } from "./context.ts";
import { fail, printErrorLines, printJson, printLines } from "./output.ts";
import { canConfirm, terminalConfirm } from "./prompt.ts";

export function registerRollback(program: Command): void {
  program
    .command("rollback")
    .description(t("cli.rollback.description"))
    .argument("<n>", t("cli.rollback.argument"))
    .action(async (value: string, _flags: unknown, command: Command) => {
      const context = await requireBook(command, "rollback");
      if (!context) return;
      const { json, yes } = context.options;
      if (!/^\d+$/u.test(value) || Number(value) < 1) {
        fail(json, "rollback", [t("cli.rollback.badChapter", { value })]);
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
        // JSON output is for scripts, which must say --yes themselves.
        if (!canConfirm(yes) || (json && !yes)) {
          fail(json, "rollback", [...summary, t("cli.confirm.needYes")]);
          return;
        }
        if (!json) printErrorLines(summary);
        if (!(await terminalConfirm(yes)(t("cli.rollback.confirm")))) {
          printLines([t("cli.rollback.cancelled")]);
          return;
        }

        const result = await rollback(context.paths, chapter, stateOptions(context));
        if (json) printJson({ ok: true, command: "rollback", ...result });
        else printLines([t("cli.rollback.done", { last: chapter - 1, trash: result.trashDir })]);
      } catch (error) {
        if (error instanceof RollbackError) {
          const snapshots = await listSnapshots(context.paths);
          fail(json, "rollback", [
            t("cli.rollback.noSnapshot", {
              chapter: error.chapter,
              snapshots: snapshots.length > 0 ? snapshots.join(", ") : t("cli.list.none"),
            }),
          ]);
          return;
        }
        if (!reportKnownError(error, json, "rollback")) throw error;
      }
    });
}
