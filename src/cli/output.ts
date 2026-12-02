import type { Command } from "commander";
import { t } from "../i18n/index.ts";
import type { LLMErrorKind } from "../llm/errors.ts";

/** An LLM error in the UI language; the server's own words (`message`) go inside. */
export function describeLLMError(error: {
  kind: LLMErrorKind;
  message: string;
  provider?: string | undefined;
}): string {
  return t(`llm.error.${error.kind}`, { provider: error.provider ?? "?", detail: error.message });
}

/** Options every command accepts. */
export interface GlobalOptions {
  json: boolean;
  yes: boolean;
  book: string | undefined;
}

export function getGlobalOptions(command: Command): GlobalOptions {
  const opts = command.optsWithGlobals<{ json?: boolean; yes?: boolean; book?: string }>();
  return { json: opts.json === true, yes: opts.yes === true, book: opts.book };
}

/** Prints an error (as JSON with --json) and marks the command as failed. */
export function fail(json: boolean, command: string, lines: readonly string[]): void {
  if (json) printJson({ ok: false, command, error: lines.join("\n") });
  else printErrorLines(lines);
  process.exitCode = 1;
}

export function printLines(lines: readonly string[]): void {
  process.stdout.write(`${lines.join("\n")}\n`);
}

export function printErrorLines(lines: readonly string[]): void {
  process.stderr.write(`${lines.join("\n")}\n`);
}

export function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}
