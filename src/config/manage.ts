/**
 * Managing providers and models: what `storyloom provider …`, `storyloom models …` and the
 * desktop app's settings do. Every change edits `storyloom.config.yaml` in place (comments
 * and layout kept, see edit.ts), is validated as a whole, and is written only if valid.
 */
import path from "node:path";
import type { MessageVars } from "../i18n/index.ts";
import { readTextFile, writeFileAtomic } from "../io/fs.ts";
import { CONFIG_FILE_NAME } from "../io/paths.ts";
import { resolveRoute } from "../llm/service.ts";
import { YamlEditor } from "./edit.ts";
import { parseConfig, type ConfigIssue } from "./load.ts";
import type { ProviderPreset } from "./presets.ts";
import type { StoryloomConfig } from "./schema.ts";

/** A model of a provider, written `provider/model` (the model id may contain slashes). */
export interface ModelRef {
  provider: string;
  model: string;
}

export function parseModelRef(text: string): ModelRef | undefined {
  const slash = text.indexOf("/");
  if (slash <= 0 || slash === text.length - 1) return undefined;
  return { provider: text.slice(0, slash), model: text.slice(slash + 1) };
}

export function formatModelRef(ref: ModelRef): string {
  return `${ref.provider}/${ref.model}`;
}

export interface ManageError {
  messageKey: string;
  vars: MessageVars;
}

export type EditOutcome =
  | { ok: true; file: string; config: StoryloomConfig }
  | { ok: false; file: string; error: ManageError }
  | { ok: false; file: string; issues: ConfigIssue[] };

/** A change: edits the YAML, or returns why it cannot be made. */
export type ConfigChange = (editor: YamlEditor, config: StoryloomConfig) => ManageError | undefined;

/** Applies `change` to the project's config file. Nothing is written unless the result is valid. */
export async function editProjectConfig(
  projectRoot: string,
  change: ConfigChange,
): Promise<EditOutcome> {
  const file = path.join(projectRoot, CONFIG_FILE_NAME);
  const text = await readTextFile(file);
  const before = parseConfig(text, file);
  if (!before.ok) return { ok: false, file, issues: before.issues };
  const editor = new YamlEditor(text);
  const error = change(editor, before.config);
  if (error) return { ok: false, file, error };
  const after = parseConfig(editor.text, file);
  if (!after.ok) return { ok: false, file, issues: after.issues };
  if (editor.text !== text) await writeFileAtomic(file, editor.text);
  return { ok: true, file, config: after.config };
}

/** Where a provider is used: `models.default` and `models.routes.<key>`. */
export function providerUses(config: StoryloomConfig, provider: string): string[] {
  const uses: string[] = [];
  if (config.models.default.provider === provider) uses.push("models.default");
  for (const [key, route] of Object.entries(config.models.routes))
    if ((route.provider ?? config.models.default.provider) === provider)
      uses.push(`models.routes.${key}`);
  return uses;
}

const unknownProvider = (provider: string): ManageError => ({
  messageKey: "models.error.unknownProvider",
  vars: { provider },
});

// ---- Changes ----------------------------------------------------------------------------

export function addProvider(
  preset: ProviderPreset,
  name: string,
  overrides: { baseURL?: string; apiKeyEnv?: string | null; label?: string } = {},
): ConfigChange {
  return (editor, config) => {
    if (!/^[\p{L}\p{N}_-]+$/u.test(name))
      return { messageKey: "models.error.badProviderName", vars: { provider: name } };
    if (Object.hasOwn(config.providers, name))
      return { messageKey: "models.error.providerExists", vars: { provider: name } };
    editor.set(["providers", name], {
      label: overrides.label ?? preset.label,
      baseURL: overrides.baseURL ?? preset.baseURL,
      apiKeyEnv: overrides.apiKeyEnv === undefined ? preset.apiKeyEnv : overrides.apiKeyEnv,
      api: preset.api,
      ...(preset.capabilities && Object.keys(preset.capabilities).length > 0
        ? { capabilities: preset.capabilities }
        : {}),
    });
    return undefined;
  };
}

export function removeProvider(name: string): ConfigChange {
  return (editor, config) => {
    if (!Object.hasOwn(config.providers, name)) return unknownProvider(name);
    const uses = providerUses(config, name);
    if (uses.length > 0)
      return {
        messageKey: "models.error.providerInUse",
        vars: { provider: name, uses: uses.join(", ") },
      };
    editor.delete(["providers", name]);
    return undefined;
  };
}

export function setProviderEnabled(name: string, enabled: boolean): ConfigChange {
  return (editor, config) => {
    if (!Object.hasOwn(config.providers, name)) return unknownProvider(name);
    const uses = providerUses(config, name);
    if (!enabled && uses.length > 0)
      return {
        messageKey: "models.error.providerInUse",
        vars: { provider: name, uses: uses.join(", ") },
      };
    if (enabled) editor.delete(["providers", name, "enabled"]);
    else editor.set(["providers", name, "enabled"], false);
    return undefined;
  };
}

export interface ProviderFields {
  label?: string | null;
  baseURL?: string;
  api?: "responses" | "chat" | "auto";
  apiKeyEnv?: string | null;
}

export function updateProvider(name: string, fields: ProviderFields): ConfigChange {
  return (editor, config) => {
    if (!Object.hasOwn(config.providers, name)) return unknownProvider(name);
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined) continue;
      if (key === "label" && (value === null || value === ""))
        editor.delete(["providers", name, key]);
      else editor.set(["providers", name, key], value);
    }
    return undefined;
  };
}

/** The provider's model list as written in the file (ids, or objects with a label). */
function rawModels(editor: YamlEditor, provider: string): unknown[] {
  const value = editor.get(["providers", provider, "models"]);
  return Array.isArray(value) ? value : [];
}

function idOf(entry: unknown): string | undefined {
  if (typeof entry === "string") return entry;
  if (entry !== null && typeof entry === "object" && "id" in entry) {
    const id = entry.id;
    return typeof id === "string" ? id : undefined;
  }
  return undefined;
}

export function addModels(provider: string, ids: readonly string[]): ConfigChange {
  return (editor, config) => {
    if (!Object.hasOwn(config.providers, provider)) return unknownProvider(provider);
    const list = rawModels(editor, provider);
    const known = new Set(list.map(idOf));
    const added = ids.filter((id) => id !== "" && !known.has(id) && known.add(id));
    if (added.length > 0) editor.set(["providers", provider, "models"], [...list, ...added]);
    return undefined;
  };
}

export function removeModels(provider: string, ids: readonly string[]): ConfigChange {
  return (editor, config) => {
    if (!Object.hasOwn(config.providers, provider)) return unknownProvider(provider);
    const drop = new Set(ids);
    const list = rawModels(editor, provider);
    const kept = list.filter((entry) => !drop.has(idOf(entry) ?? ""));
    if (kept.length === list.length) return undefined;
    if (kept.length === 0) editor.delete(["providers", provider, "models"]);
    else editor.set(["providers", provider, "models"], kept);
    return undefined;
  };
}

/**
 * Makes `ref` the default model, or the model of one route (`writer`, `auditor`, …).
 * The model is also added to its provider's list, so pickers show it next time.
 */
export function useModel(ref: ModelRef, route?: string): ConfigChange {
  return (editor, config) => {
    const provider = config.providers[ref.provider];
    if (provider === undefined) return unknownProvider(ref.provider);
    if (!provider.enabled)
      return { messageKey: "models.error.providerDisabled", vars: { provider: ref.provider } };
    if (route !== undefined && !/^[\p{L}\p{N}_-]+$/u.test(route))
      return { messageKey: "models.error.badRoute", vars: { route } };
    addModels(ref.provider, [ref.model])(editor, config);

    if (route === undefined) {
      editor.set(["models", "default", "provider"], ref.provider);
      editor.set(["models", "default", "model"], ref.model);
    } else if (Object.hasOwn(config.models.routes, route)) {
      editor.set(["models", "routes", route, "provider"], ref.provider);
      editor.set(["models", "routes", route, "model"], ref.model);
    } else {
      editor.set(
        ["models", "routes", route],
        { provider: ref.provider, model: ref.model },
        { flow: true },
      );
    }
    return undefined;
  };
}

/** Lets a route use `models.default` again (its other settings go too). */
export function clearRoute(route: string): ConfigChange {
  return (editor) => {
    editor.delete(["models", "routes", route]);
    return undefined;
  };
}

// ---- Reading ----------------------------------------------------------------------------

/**
 * The model to test a provider with: the default's or a route's when they use it, otherwise
 * the first saved model. null when there is none.
 */
export function probeModelFor(config: StoryloomConfig, provider: string): string | null {
  if (config.models.default.provider === provider) return config.models.default.model;
  for (const route of Object.keys(config.models.routes)) {
    const resolved = resolveRoute(config, route);
    if (resolved.providerName === provider) return resolved.model;
  }
  return config.providers[provider]?.models[0]?.id ?? null;
}

export interface ModelChoice extends ModelRef {
  providerLabel: string;
  label: string | null;
  contextWindow: number | null;
  /** Where it is used: "default" and route keys. */
  usedBy: string[];
}

/** Every model a picker can offer: the saved lists of enabled providers, plus models in use. */
export function modelChoices(config: StoryloomConfig): ModelChoice[] {
  const usedBy = new Map<string, string[]>();
  const use = (ref: ModelRef, by: string) => {
    const key = formatModelRef(ref);
    usedBy.set(key, [...(usedBy.get(key) ?? []), by]);
  };
  const base = config.models.default;
  use(base, "default");
  for (const [key, route] of Object.entries(config.models.routes))
    if (route.provider !== undefined || route.model !== undefined)
      use({ provider: route.provider ?? base.provider, model: route.model ?? base.model }, key);

  const choices: ModelChoice[] = [];
  const seen = new Set<string>();
  const add = (ref: ModelRef, label: string | null, contextWindow: number | null) => {
    const key = formatModelRef(ref);
    if (seen.has(key)) return;
    seen.add(key);
    const provider = config.providers[ref.provider];
    choices.push({
      ...ref,
      providerLabel: provider?.label ?? ref.provider,
      label,
      contextWindow:
        contextWindow ??
        (Object.hasOwn(config.models.contextWindow, ref.model)
          ? (config.models.contextWindow[ref.model] ?? null)
          : null),
      usedBy: usedBy.get(key) ?? [],
    });
  };
  for (const [name, provider] of Object.entries(config.providers)) {
    if (!provider.enabled) continue;
    for (const model of provider.models)
      add({ provider: name, model: model.id }, model.label ?? null, model.contextWindow ?? null);
  }
  for (const key of usedBy.keys()) {
    const ref = parseModelRef(key);
    if (ref) add(ref, null, null);
  }
  return choices;
}
