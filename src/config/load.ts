import path from "node:path";
import { parseDocument } from "yaml";
import { findUp, readTextFile } from "../io/fs.ts";
import { CONFIG_FILE_NAME } from "../io/paths.ts";
import { configSchema, type StoryloomConfig } from "./schema.ts";
import { formatIssue, parseYaml, type ValidationIssue } from "./yaml.ts";

export type ConfigIssue = ValidationIssue;

export type ConfigLoadResult =
  | { ok: true; file: string; config: StoryloomConfig }
  | { ok: false; file: string; issues: ConfigIssue[] };

/** The nearest folder at or above `startDir` that holds a Storyloom config file. */
export function findProjectRoot(startDir: string): Promise<string | undefined> {
  return findUp(startDir, CONFIG_FILE_NAME);
}

export async function loadConfig(projectRoot: string): Promise<ConfigLoadResult> {
  const file = path.join(projectRoot, CONFIG_FILE_NAME);
  return parseConfig(await readTextFile(file), file);
}

/** Parses and validates config text. Never throws for bad input; problems come back as issues. */
export function parseConfig(text: string, file: string): ConfigLoadResult {
  const result = parseYaml(text, file, configSchema);
  return result.ok ? { ok: true, file, config: result.value } : result;
}

/**
 * Reads `ui.locale` without validating the rest, so config errors can be shown
 * in the user's language even when the config is broken.
 */
export function peekUiLocale(text: string): string | undefined {
  try {
    const value = parseDocument(text).getIn(["ui", "locale"]);
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Renders a config issue in the active UI language. */
export function formatConfigIssue(issue: ConfigIssue, file: string): string {
  return formatIssue(issue, file);
}
