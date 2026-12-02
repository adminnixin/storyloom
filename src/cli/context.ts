import type { Command } from "commander";
import { AgentError } from "../agents/agent.ts";
import { AskToolsError } from "../ask/tools.ts";
import { PromptFileError } from "../agents/prompts.ts";
import { BibleError } from "../book/bible.ts";
import { ChapterRulesError } from "../book/chapter-rules.ts";
import { BookError } from "../book/create.ts";
import { ExportError } from "../book/export.ts";
import { ImportError } from "../book/import.ts";
import { PipelineError } from "../pipeline/definition.ts";
import { PluginError } from "../pipeline/registry.ts";
import { RunFileError } from "../pipeline/run.ts";
import { resolveBook } from "../book/find.ts";
import type { BookPaths } from "../book/paths.ts";
import type { BookConfig } from "../book/schema.ts";
import { findProjectRoot, formatConfigIssue, loadConfig } from "../config/load.ts";
import type { StoryloomConfig } from "../config/schema.ts";
import { formatIssue } from "../config/yaml.ts";
import { t } from "../i18n/index.ts";
import { LockError } from "../io/lock.ts";
import { CONFIG_FILE_NAME } from "../io/paths.ts";
import { StateFileError } from "../state/store.ts";
import { fail, getGlobalOptions, type GlobalOptions } from "./output.ts";

export interface ProjectContext {
  root: string;
  config: StoryloomConfig;
  options: GlobalOptions;
}

export interface BookContext extends ProjectContext {
  paths: BookPaths;
  book: BookConfig;
}

/** The project around the current folder, with a valid config; prints why not otherwise. */
export async function requireProject(
  command: Command,
  name: string,
): Promise<ProjectContext | undefined> {
  const options = getGlobalOptions(command);
  const root = await findProjectRoot(process.cwd());
  if (root === undefined) {
    fail(options.json, name, [
      t("cli.error.noProject", { file: CONFIG_FILE_NAME, dir: process.cwd() }),
    ]);
    return undefined;
  }
  const loaded = await loadConfig(root);
  if (!loaded.ok) {
    fail(options.json, name, [
      t("cli.doctor.configInvalid", { count: loaded.issues.length }),
      ...loaded.issues.map((issue) => `  ${formatConfigIssue(issue, loaded.file)}`),
    ]);
    return undefined;
  }
  return { root, config: loaded.config, options };
}

/** The book chosen with --book, or the only one in the project. */
export async function requireBook(
  command: Command,
  name: string,
): Promise<BookContext | undefined> {
  const project = await requireProject(command, name);
  if (!project) return undefined;
  const lookup = await resolveBook(project.root, project.options.book);
  if (!lookup.ok) {
    const file = lookup.file;
    fail(project.options.json, name, [
      t(lookup.messageKey, lookup.vars),
      ...(lookup.issues ?? []).map((issue) => `  ${formatIssue(issue, file ?? "")}`),
    ]);
    return undefined;
  }
  return { ...project, paths: lookup.paths, book: lookup.book };
}

/** Options for state functions from a book and the project config. */
export function stateOptions(context: BookContext) {
  return { language: context.book.language, customTypes: context.config.state.customTypes };
}

/** Errors the user can act on, in their language; undefined for anything else. */
export function describeKnownError(error: unknown): string[] | undefined {
  if (error instanceof BookError || error instanceof ExportError || error instanceof ImportError) {
    return [t(error.messageKey, error.vars)];
  }
  if (error instanceof ChapterRulesError || error instanceof AskToolsError) return error.lines;
  if (error instanceof LockError) {
    const holder = error.holder ? `${error.holder.host}, pid ${error.holder.pid}` : error.file;
    return [t("cli.error.locked", { holder })];
  }
  if (
    error instanceof AgentError ||
    error instanceof PipelineError ||
    error instanceof BibleError ||
    error instanceof PromptFileError
  ) {
    return error.lines;
  }
  if (error instanceof PluginError || error instanceof RunFileError) {
    return [t("cli.error.file", { file: error.file, detail: error.message })];
  }
  if (error instanceof StateFileError) {
    return [
      t("state.error.badFile", { file: error.file }),
      ...error.lines.map((line) => `  ${line}`),
    ];
  }
  return undefined;
}

/** Prints errors the user can act on in their language. Returns false for anything else. */
export function reportKnownError(error: unknown, json: boolean, name: string): boolean {
  const lines = describeKnownError(error);
  if (lines === undefined) return false;
  fail(json, name, lines);
  return true;
}
