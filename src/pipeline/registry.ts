/**
 * The registry of named code steps, conditions and checks. Built-ins come first; plugins
 * (`plugins/*.mjs`, only with `plugins.enabled: true`) may add more or replace them.
 *
 * A plugin module exports any of:
 *   export const steps = { "my-step": async (context) => ({ status: "ok" }) };
 *   export const predicates = { isLastChapter: (context) => … };
 *   export const checks = { "no-adverbs": (context) => [ …audit issues ] };
 */
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { StoryloomConfig } from "../config/schema.ts";
import type { MessageVars } from "../i18n/index.ts";
import { listFileNames } from "../io/fs.ts";
import { BUILTIN_CHECKS, BUILTIN_PREDICATES, BUILTIN_STEPS } from "./steps/builtins.ts";
import type { Registry } from "./types.ts";

export function builtinRegistry(): Registry {
  return {
    steps: new Map(BUILTIN_STEPS),
    predicates: new Map(BUILTIN_PREDICATES),
    checks: new Map(BUILTIN_CHECKS),
  };
}

/** A plugin that could not be loaded. */
export class PluginError extends Error {
  readonly file: string;

  constructor(file: string, detail: string) {
    super(`${file}: ${detail}`);
    this.name = "PluginError";
    this.file = file;
  }
}

/**
 * Built-ins plus the project's plugins. `warn` is told once that plugins run arbitrary
 * code, and with which files.
 */
export async function createRegistry(
  projectRoot: string,
  config: StoryloomConfig,
  warn: (messageKey: string, vars: MessageVars) => void,
): Promise<Registry> {
  const registry = builtinRegistry();
  if (!config.plugins.enabled) return registry;

  const dir = path.join(projectRoot, "plugins");
  const files = (await listFileNames(dir)).filter((name) => name.endsWith(".mjs"));
  if (files.length === 0) return registry;
  warn("pipeline.plugins.warning", { files: files.join(", ") });

  for (const name of files) {
    const file = path.join(dir, name);
    let module: Record<string, unknown>;
    try {
      module = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
    } catch (error) {
      throw new PluginError(file, error instanceof Error ? error.message : String(error));
    }
    addAll(registry.steps, module.steps, file);
    addAll(registry.predicates, module.predicates, file);
    addAll(registry.checks, module.checks, file);
  }
  return registry;
}

function addAll<T>(target: Map<string, T>, exported: unknown, file: string): void {
  if (exported === undefined) return;
  if (exported === null || typeof exported !== "object")
    throw new PluginError(file, "exports must be objects of functions");
  for (const [name, value] of Object.entries(exported)) {
    if (typeof value !== "function") throw new PluginError(file, `"${name}" is not a function`);
    target.set(name, value as T);
  }
}
