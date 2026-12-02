import type { Command } from "commander";
import { t } from "../i18n/index.ts";
import { threadLines } from "../state/projections.ts";
import type { ThreadStatus } from "../state/schema.ts";
import { loadState } from "../state/store.ts";
import { reportKnownError, requireBook } from "./context.ts";
import { printJson, printLines } from "./output.ts";

const ORDER: readonly ThreadStatus[] = ["open", "progressing", "resolved", "abandoned"];
const UNRESOLVED: ReadonlySet<ThreadStatus> = new Set(["open", "progressing"]);

export function registerThreads(program: Command): void {
  program
    .command("threads")
    .description(t("cli.threads.description"))
    .option("--open", t("cli.threads.option.open"))
    .action(async (flags: { open?: boolean }, command: Command) => {
      const context = await requireBook(command, "threads");
      if (!context) return;
      const { json } = context.options;
      try {
        const state = await loadState(context.paths.state);
        const threads = state.threads.filter(
          (thread) => flags.open !== true || UNRESOLVED.has(thread.status),
        );
        if (json) {
          printJson({ ok: true, command: "threads", book: context.paths.id, threads });
          return;
        }
        if (threads.length === 0) {
          printLines([t("cli.threads.none")]);
          return;
        }
        const lines: string[] = [];
        for (const status of ORDER) {
          const group = threads.filter((thread) => thread.status === status);
          if (group.length === 0) continue;
          lines.push(
            `${t(`state.status.${status}`)}:`,
            ...group.flatMap((thread) => threadLines(thread).map((line) => `  ${line}`)),
            "",
          );
        }
        printLines(lines.slice(0, -1));
      } catch (error) {
        if (!reportKnownError(error, json, "threads")) throw error;
      }
    });
}
