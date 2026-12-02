import path from "node:path";
import { Option, type Command } from "commander";
import { runArchitect } from "../book/architect.ts";
import { createBook } from "../book/create.ts";
import { BOOK_MODES, type BookMode } from "../book/schema.ts";
import { t } from "../i18n/index.ts";
import { readTextFileIfExists } from "../io/fs.ts";
import { LLMError } from "../llm/errors.ts";
import { formatStateIssue } from "../state/issues.ts";
import { reportKnownError, requireProject } from "./context.ts";
import { createLLMFactory } from "./llm.ts";
import { describeLLMError, fail, printErrorLines, printJson, printLines } from "./output.ts";

interface NewBookFlags {
  title: string;
  lang: string;
  genre?: string;
  mode?: BookMode;
  id?: string;
  brief?: string;
}

export function registerBook(program: Command): void {
  const book = program.command("book").description(t("cli.book.description"));

  book
    .command("new")
    .description(t("cli.book.new.description"))
    .requiredOption("--title <title>", t("cli.book.option.title"))
    .requiredOption("--lang <tag>", t("cli.book.option.lang"))
    .option("--genre <genre>", t("cli.book.option.genre"))
    .addOption(new Option("--mode <mode>", t("cli.book.option.mode")).choices(BOOK_MODES))
    .option("--id <id>", t("cli.book.option.id"))
    .option("--brief <file>", t("cli.book.option.brief"))
    .action(async (flags: NewBookFlags, command: Command) => {
      const project = await requireProject(command, "book new");
      if (!project) return;
      const { json } = project.options;

      // Read the brief first, so a wrong path fails before anything is created.
      let brief: string | undefined;
      if (flags.brief !== undefined) {
        brief = await readTextFileIfExists(path.resolve(flags.brief));
        if (brief === undefined) {
          fail(json, "book new", [t("cli.book.briefMissing", { file: flags.brief })]);
          return;
        }
      }

      try {
        const created = await createBook(project.root, {
          title: flags.title,
          language: flags.lang,
          ...(flags.genre === undefined ? {} : { genre: flags.genre }),
          ...(flags.mode === undefined ? {} : { mode: flags.mode }),
          ...(flags.id === undefined ? {} : { id: flags.id }),
        });
        const relative = (dir: string) => path.relative(process.cwd(), dir) || ".";
        const lines = [
          t("cli.book.created", { title: created.book.title, dir: relative(created.paths.dir) }),
          t("cli.book.details", {
            language: created.book.language,
            unit: t(`book.unit.${created.lengthUnit}`),
            mode: t(`book.mode.${created.book.mode}`),
          }),
        ];

        let architect: Awaited<ReturnType<typeof runArchitect>> | undefined;
        if (brief !== undefined) {
          const context = { ...project, paths: created.paths, book: created.book };
          if (!json) printErrorLines([t("cli.book.architectRunning")]);
          try {
            const llmFor = await createLLMFactory(context, json);
            architect = await runArchitect({
              root: project.root,
              config: project.config,
              paths: created.paths,
              book: created.book,
              llm: llmFor(0),
              brief,
            });
          } catch (error) {
            const reason =
              error instanceof LLMError
                ? describeLLMError(error)
                : error instanceof Error
                  ? error.message
                  : String(error);
            fail(json, "book new", [...lines, t("cli.book.architectFailed", { reason })]);
            return;
          }
          lines.push(t("cli.book.architect", { count: architect.files.length }));
          if (architect.state.ok)
            lines.push(
              t("cli.book.architectState", { count: architect.state.state.characters.length }),
            );
          else
            lines.push(
              t("cli.book.architectStateFailed"),
              ...architect.state.issues.map((issue) => `  ${formatStateIssue(issue)}`),
            );
        }

        if (json) {
          printJson({
            ok: true,
            command: "book new",
            id: created.paths.id,
            dir: created.paths.dir,
            book: created.book,
            lengthUnit: created.lengthUnit,
            files: created.files,
            ...(architect
              ? {
                  architect: {
                    files: architect.files,
                    stateOk: architect.state.ok,
                    issues: architect.state.issues,
                  },
                }
              : {}),
          });
          return;
        }
        printLines([...lines, "", t("cli.book.next", { bible: relative(created.paths.bible) })]);
      } catch (error) {
        if (!reportKnownError(error, json, "book new")) throw error;
      }
    });
}
