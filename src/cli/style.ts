/** `storyloom style analyze <file>`: drafts bible/style.md from a sample of the author's prose. */
import path from "node:path";
import type { Command } from "commander";
import { analyzeStyle, StyleError } from "../book/style.ts";
import { t } from "../i18n/index.ts";
import { readTextFileIfExists } from "../io/fs.ts";
import { LLMError } from "../llm/errors.ts";
import { reportKnownError, requireBook } from "./context.ts";
import { createLLMFactory } from "./llm.ts";
import { describeLLMError, fail, printErrorLines, printJson, printLines } from "./output.ts";

const DEFAULT_MAX_CHARACTERS = 20_000;

export function registerStyle(program: Command): void {
  const style = program.command("style").description(t("cli.style.description"));
  style
    .command("analyze")
    .description(t("cli.style.analyze.description"))
    .argument("<file>", t("cli.style.analyze.argument"))
    .option("--max-chars <n>", t("cli.style.option.maxChars"), String(DEFAULT_MAX_CHARACTERS))
    .action(async (file: string, flags: { maxChars: string }, command: Command) => {
      const context = await requireBook(command, "style analyze");
      if (!context) return;
      const { json } = context.options;
      if (!/^\d+$/u.test(flags.maxChars) || Number(flags.maxChars) < 100) {
        fail(json, "style analyze", [t("cli.style.badMax", { value: flags.maxChars })]);
        return;
      }
      const sample = await readTextFileIfExists(path.resolve(file));
      if (sample === undefined || sample.trim() === "") {
        fail(json, "style analyze", [t("cli.style.noSample", { file })]);
        return;
      }
      try {
        if (!json) printErrorLines([t("cli.style.running")]);
        const llmFor = await createLLMFactory(context, json);
        const result = await analyzeStyle({
          root: context.root,
          config: context.config,
          paths: context.paths,
          book: context.book,
          llm: llmFor(0),
          sample,
          maxCharacters: Number(flags.maxChars),
        });
        const relative = (p: string) => path.relative(process.cwd(), p);
        if (json) {
          printJson({ ok: true, command: "style analyze", ...result });
          return;
        }
        const { stats } = result;
        printLines([
          ...(result.cut ? [t("cli.style.cut", { max: Number(flags.maxChars) })] : []),
          t("cli.style.stats", {
            sentences: stats.sentences,
            sentenceLength: stats.sentenceLength,
            unit: t(`book.unit.${stats.unit}`),
            dialogue: stats.dialogue,
          }),
          t("cli.style.written", { file: relative(result.file) }),
          ...(result.previous
            ? [t("cli.style.previous", { file: relative(result.previous) })]
            : []),
          t("cli.style.editHint"),
        ]);
      } catch (error) {
        if (error instanceof LLMError) fail(json, "style analyze", [describeLLMError(error)]);
        else if (error instanceof StyleError) fail(json, "style analyze", [t("cli.style.empty")]);
        else if (!reportKnownError(error, json, "style analyze")) throw error;
      }
    });
}
