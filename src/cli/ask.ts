/**
 * `storyloom ask ["question"]`: one question, or a conversation when no question is given.
 * The agent works through Storyloom's own tools; destructive ones need the author's yes.
 */
import { createInterface } from "node:readline/promises";
import type { Command } from "commander";
import { AskSession, type AskUI } from "../ask/session.ts";
import { loadAskTools, type AskHost } from "../ask/tools.ts";
import { resolveBook } from "../book/find.ts";
import { activeI18n, t } from "../i18n/index.ts";
import { LLMError } from "../llm/errors.ts";
import { runNextChapter } from "../pipeline/runner.ts";
import { requireProject, reportKnownError, type ProjectContext } from "./context.ts";
import { createAskLLM } from "./llm.ts";
import { describeLLMError, fail, printErrorLines, printJson, printLines } from "./output.ts";
import { terminalConfirm } from "./prompt.ts";
import { setupFor } from "./write.ts";

interface AskFlags {
  allowDestructive?: boolean;
}

const EXIT_WORDS = new Set(["exit", "quit", ":q"]);

export function registerAsk(program: Command): void {
  program
    .command("ask")
    .description(t("cli.ask.description"))
    .argument("[question...]", t("cli.ask.argument"))
    .option("--allow-destructive", t("cli.ask.option.allowDestructive"))
    .action(async (words: string[], flags: AskFlags, command: Command) => {
      const context = await requireProject(command, "ask");
      if (!context) return;
      const { json } = context.options;
      try {
        const session = new AskSession({
          host: cliHost(context),
          llm: await createAskLLM(context, json),
          tools: await loadAskTools(context.root),
          ui: cliUI(context, flags),
        });
        const question = words.join(" ").trim();
        if (question !== "") {
          await answer(session, question, json);
          return;
        }
        if (json || !process.stdin.isTTY) {
          fail(json, "ask", [t("cli.ask.argument")]);
          return;
        }
        await converse(session);
      } catch (error) {
        reportAskError(error, context, json);
      }
    });
}

async function answer(session: AskSession, question: string, json: boolean): Promise<void> {
  const result = await session.ask(question);
  if (json) {
    printJson({ ok: !result.stopped, command: "ask", answer: result.text, usage: result.usage });
    return;
  }
  printLines([result.text]);
  if (result.usage) printErrorLines([t("cli.ask.usage", { ...result.usage })]);
}

/** A conversation in the terminal until the author types "exit" (or presses Ctrl+D). */
async function converse(session: AskSession): Promise<void> {
  printErrorLines([t("cli.ask.hello")]);
  for (;;) {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    let line: string;
    try {
      line = (await rl.question(t("cli.ask.prompt"))).trim();
    } catch {
      return; // Ctrl+D or Ctrl+C
    } finally {
      rl.close();
    }
    if (EXIT_WORDS.has(line.toLocaleLowerCase(activeI18n().locale))) return;
    if (line === "") continue;
    await answer(session, line, false);
  }
}

function cliHost(context: ProjectContext): AskHost {
  return {
    root: context.root,
    config: context.config,
    async writeChapter(bookId, note) {
      const lookup = await resolveBook(context.root, bookId);
      if (!lookup.ok) return { status: "failed", message: t(lookup.messageKey, lookup.vars) };
      const bookContext = { ...context, paths: lookup.paths, book: lookup.book };
      const result = await runNextChapter(await setupFor(bookContext), note ? { note } : {});
      const message = result.error
        ? t(result.error.messageKey, result.error.vars)
        : result.status === "committed"
          ? t("cli.write.committed", { chapter: result.chapter, file: result.file ?? "" })
          : result.status === "awaiting-author"
            ? t("cli.write.awaitingAuthor", { chapter: result.chapter, file: result.draft ?? "" })
            : t("cli.write.awaiting", { chapter: result.chapter });
      return { chapter: result.chapter, status: result.status, message };
    },
  };
}

function cliUI(context: ProjectContext, flags: AskFlags): AskUI {
  const { json, yes } = context.options;
  const show = (line: string) => {
    if (!json) printErrorLines([line]);
  };
  return {
    event(event) {
      switch (event.type) {
        case "tool":
          show(
            t(event.kind === "read" ? "cli.ask.tool" : "cli.ask.toolChange", {
              tool: event.tool,
              args: JSON.stringify(event.args),
            }),
          );
          break;
        case "result":
          show(
            t(event.ok ? "cli.ask.result" : "cli.ask.failed", {
              preview: event.preview.replace(/\s+/gu, " ").slice(0, 100),
            }),
          );
          break;
        case "declined":
          show(t("cli.ask.declined"));
          break;
      }
    },
    // --yes alone never removes the author's work: that needs --allow-destructive too.
    async confirm(question) {
      if (yes && flags.allowDestructive === true) return true;
      if (!process.stdin.isTTY) {
        show(`${question}\n${t("cli.ask.needConfirm")}`);
        return false;
      }
      return terminalConfirm(false)(question);
    },
  };
}

function reportAskError(error: unknown, context: ProjectContext, json: boolean): void {
  if (error instanceof LLMError) {
    const noTools = error.kind === "unsupported" && /tool calling/u.test(error.message);
    fail(json, "ask", [
      noTools
        ? t("ask.error.noTools", {
            provider: error.provider ?? context.config.models.default.provider,
          })
        : describeLLMError(error),
    ]);
    return;
  }
  if (!reportKnownError(error, json, "ask")) throw error;
}
