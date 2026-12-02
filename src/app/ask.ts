/** The Ask agent for the desktop app: the same session as `storyloom ask`, errors as lines. */
import { AskSession, type AskAnswer, type AskUI } from "../ask/session.ts";
import { loadAskTools, type AskHost } from "../ask/tools.ts";
import { describeKnownError } from "../cli/context.ts";
import { createAskLLM } from "../cli/llm.ts";
import { formatConfigIssue, loadConfig } from "../config/load.ts";
import { t } from "../i18n/index.ts";
import { LLMError } from "../llm/errors.ts";
import type { AppResult } from "./settings.ts";

export type { AskAnswer, AskUI };
export type { AskEvent } from "../ask/session.ts";

/** Writes the next chapter of a book; the app runs it with its own progress and review. */
export type WriteForAsk = AskHost["writeChapter"];

export async function startAskSession(
  root: string,
  ui: AskUI,
  writeChapter: WriteForAsk,
): Promise<AppResult<AskSession>> {
  try {
    const loaded = await loadConfig(root);
    if (!loaded.ok)
      return {
        ok: false,
        error: [
          t("cli.doctor.configInvalid", { count: loaded.issues.length }),
          ...loaded.issues.map((issue) => formatConfigIssue(issue, loaded.file)),
        ],
      };
    const context = { root, config: loaded.config };
    const session = new AskSession({
      host: { ...context, writeChapter },
      llm: await createAskLLM(context, true),
      tools: await loadAskTools(root),
      ui,
    });
    return { ok: true, value: session };
  } catch (error) {
    return { ok: false, error: askErrorLines(error, null) };
  }
}

export async function askQuestion(
  session: AskSession,
  question: string,
  provider: string | null,
): Promise<AppResult<AskAnswer>> {
  if (question.trim() === "") return { ok: false, error: [t("app.error.badRequest")] };
  try {
    return { ok: true, value: await session.ask(question.trim()) };
  } catch (error) {
    return { ok: false, error: askErrorLines(error, provider) };
  }
}

function askErrorLines(error: unknown, provider: string | null): string[] {
  if (error instanceof LLMError) {
    if (error.kind === "unsupported" && /tool calling/u.test(error.message))
      return [t("ask.error.noTools", { provider: error.provider ?? provider ?? "?" })];
    return [
      t(`llm.error.${error.kind}`, { provider: error.provider ?? "?", detail: error.message }),
    ];
  }
  return (
    describeKnownError(error) ?? [
      t("cli.error.unexpected", {
        message: error instanceof Error ? error.message : String(error),
      }),
    ]
  );
}
