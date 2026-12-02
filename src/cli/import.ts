/**
 * `storyloom import [file] [--split <regex>]`: splits a manuscript into chapters, shows them,
 * and after a yes rebuilds the story state chapter by chapter. Without a file it continues
 * an import that stopped.
 */
import path from "node:path";
import type { Command } from "commander";
import {
  pendingImport,
  previewImport,
  runImport,
  stageImport,
  type ImportPreview,
} from "../book/import.ts";
import { t } from "../i18n/index.ts";
import { resolveLengthUnit } from "../i18n/segment.ts";
import { readTextFileIfExists } from "../io/fs.ts";
import { reportKnownError, requireBook, type BookContext } from "./context.ts";
import { fail, printErrorLines, printJson, printLines } from "./output.ts";
import { canConfirm, terminalConfirm } from "./prompt.ts";
import { report, reportRunError, setupFor } from "./write.ts";

const PREVIEW_ROWS = 10;

export function registerImport(program: Command): void {
  program
    .command("import")
    .description(t("cli.import.description"))
    .argument("[file]", t("cli.import.argument"))
    .option("--split <regex>", t("cli.import.option.split"))
    .action(async (file: string | undefined, flags: { split?: string }, command: Command) => {
      const context = await requireBook(command, "import");
      if (!context) return;
      const { json, yes } = context.options;
      try {
        const pending = await pendingImport(context.paths);
        if (file === undefined) {
          if (!pending) {
            fail(json, "import", [t("cli.import.needFile")]);
            return;
          }
          if (!json) printErrorLines([t("cli.import.continuing", { ...pending })]);
        } else {
          if (pending) {
            fail(json, "import", [t("book.import.inProgress")]);
            return;
          }
          const text = await readTextFileIfExists(path.resolve(file));
          if (text === undefined) {
            fail(json, "import", [t("cli.import.noFile", { file })]);
            return;
          }
          const preview = await previewImport(
            context.root,
            context.paths,
            context.book,
            text,
            flags.split ?? null,
          );
          const summary = describePreview(preview, context);
          if (!canConfirm(yes) || (json && !yes)) {
            fail(json, "import", [...summary, t("cli.confirm.needYes")]);
            return;
          }
          if (!json) printErrorLines(summary);
          if (
            !(await terminalConfirm(yes)(
              t("cli.import.confirm", { count: preview.chapters.length }),
            ))
          ) {
            printLines([t("cli.rollback.cancelled")]);
            return;
          }
          await stageImport(context.paths, path.resolve(file), preview);
        }
        await importChapters(context, json);
      } catch (error) {
        if (!reportKnownError(error, json, "import"))
          reportRunError(error, context, json, "import");
      }
    });
}

function describePreview(preview: ImportPreview, context: BookContext): string[] {
  const unit = t(`book.unit.${resolveLengthUnit(context.book.language, context.book.lengthUnit)}`);
  const lines = [
    t("cli.import.found", {
      count: preview.chapters.length,
      first: preview.firstChapter,
      last: preview.firstChapter + preview.chapters.length - 1,
    }),
  ];
  for (const [i, chapter] of preview.chapters.slice(0, PREVIEW_ROWS).entries())
    lines.push(
      `  ${preview.firstChapter + i}. ${chapter.heading ?? t("cli.import.noHeading")} (${preview.lengths[i] ?? 0} ${unit})`,
    );
  if (preview.chapters.length > PREVIEW_ROWS)
    lines.push(`  ${t("cli.import.more", { count: preview.chapters.length - PREVIEW_ROWS })}`);
  if (preview.skipped > 0) lines.push(t("cli.import.skipped", { count: preview.skipped }));
  if (preview.empty > 0) lines.push(t("cli.import.empty", { count: preview.empty }));
  lines.push(t("cli.import.cost"));
  return lines;
}

async function importChapters(context: BookContext, json: boolean): Promise<void> {
  const setup = await setupFor(context);
  const outcome = await runImport(setup, ({ chapter, first, last }) => {
    if (!json)
      printErrorLines([
        t("cli.import.chapter", { chapter, done: chapter - first, total: last - first + 1 }),
      ]);
  });
  if (outcome.done) {
    const count = outcome.manifest.last - outcome.manifest.first + 1;
    if (json) printJson({ ok: true, command: "import", ...outcome.manifest, chapters: count });
    else printLines([t("cli.import.done", { count, last: outcome.manifest.last })]);
    return;
  }
  report(outcome.results, json, "import");
  if (!json) printLines([t("cli.import.resumeHint")]);
}
