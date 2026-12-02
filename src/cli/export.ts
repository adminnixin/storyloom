/** `storyloom export`: the committed chapters as Markdown, plain text or an EPUB e-book. */
import path from "node:path";
import { Option, type Command } from "commander";
import { EXPORT_FORMATS, exportToFile, type ExportFormat } from "../book/export.ts";
import { t } from "../i18n/index.ts";
import { reportKnownError, requireBook } from "./context.ts";
import { fail, printJson, printLines } from "./output.ts";

interface ExportFlags {
  format: ExportFormat;
  from?: string;
  to?: string;
  out?: string;
}

const chapterNumber = (value: string | undefined): number | null | undefined =>
  value === undefined
    ? null
    : /^\d+$/u.test(value) && Number(value) >= 1
      ? Number(value)
      : undefined;

export function registerExport(program: Command): void {
  program
    .command("export")
    .description(t("cli.export.description"))
    .addOption(
      new Option("--format <format>", t("cli.export.option.format"))
        .choices(EXPORT_FORMATS)
        .default("md"),
    )
    .option("--from <n>", t("cli.export.option.from"))
    .option("--to <n>", t("cli.export.option.to"))
    .option("--out <file>", t("cli.export.option.out"))
    .action(async (flags: ExportFlags, command: Command) => {
      const context = await requireBook(command, "export");
      if (!context) return;
      const { json } = context.options;
      const from = chapterNumber(flags.from);
      const to = chapterNumber(flags.to);
      if (from === undefined || to === undefined) {
        fail(json, "export", [
          t("cli.rollback.badChapter", { value: flags.from ?? flags.to ?? "" }),
        ]);
        return;
      }
      try {
        const result = await exportToFile(context.root, context.paths, context.book, {
          format: flags.format,
          from,
          to,
          out: flags.out === undefined ? null : path.resolve(flags.out),
        });
        if (json) printJson({ ok: true, command: "export", format: flags.format, ...result });
        else
          printLines([
            t("cli.export.done", {
              count: result.chapters,
              file: path.relative(process.cwd(), result.file),
            }),
          ]);
      } catch (error) {
        if (!reportKnownError(error, json, "export")) throw error;
      }
    });
}
