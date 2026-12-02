#!/usr/bin/env node
import path from "node:path";
import { CommanderError } from "commander";
import { z } from "zod";
import { UI_LANG_ENV, uiLocaleDirs, uiLocaleFor } from "../app/language.ts";
import { findProjectRoot } from "../config/load.ts";
import { loadI18n, setActiveI18n, t } from "../i18n/index.ts";
import { readTextFile } from "../io/fs.ts";
import { packageRoot } from "../io/paths.ts";
import { registerAsk } from "./ask.ts";
import { registerBook } from "./book.ts";
import { registerDoctor } from "./doctor.ts";
import { registerExport } from "./export.ts";
import { registerImport } from "./import.ts";
import { registerInit } from "./init.ts";
import { registerLang } from "./lang.ts";
import { registerModels } from "./models.ts";
import { registerRollback } from "./rollback.ts";
import { registerState } from "./state.ts";
import { registerStyle } from "./style.ts";
import { registerThreads } from "./threads.ts";
import { registerWrite } from "./write.ts";
import { printErrorLines, printJson } from "./output.ts";
import { createProgram } from "./program.ts";

const packageJsonSchema = z.object({ version: z.string() });

async function main(argv: readonly string[]): Promise<void> {
  const projectRoot = await findProjectRoot(process.cwd());
  const root = projectRoot ?? null;
  const choice = uiLangFlag(argv) ?? process.env[UI_LANG_ENV];
  setActiveI18n(await loadI18n(await uiLocaleFor(root, choice), uiLocaleDirs(root)));

  const program = createProgram(await readVersion());
  registerInit(program);
  registerDoctor(program);
  registerModels(program);
  registerBook(program);
  registerState(program);
  registerThreads(program);
  registerRollback(program);
  registerWrite(program);
  registerStyle(program);
  registerExport(program);
  registerImport(program);
  registerAsk(program);
  registerLang(program);

  try {
    await program.parseAsync(argv);
  } catch (error) {
    // Commander has already printed its own (localized) message for parse errors and help.
    if (error instanceof CommanderError) {
      process.exitCode = error.exitCode;
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    if (program.opts<{ json?: boolean }>().json === true) printJson({ ok: false, error: message });
    else printErrorLines([t("cli.error.unexpected", { message })]);
    process.exitCode = 1;
  }
}

/**
 * `--ui-lang <tag>` is read before Commander runs, because the help and error messages
 * Commander prints must already be in that language.
 */
function uiLangFlag(argv: readonly string[]): string | undefined {
  for (const [i, arg] of argv.entries()) {
    if (arg === "--") return undefined;
    if (arg === "--ui-lang") return argv[i + 1];
    if (arg.startsWith("--ui-lang=")) return arg.slice("--ui-lang=".length);
  }
  return undefined;
}

async function readVersion(): Promise<string> {
  const text = await readTextFile(path.join(packageRoot, "package.json"));
  return packageJsonSchema.parse(JSON.parse(text)).version;
}

await main(process.argv);
