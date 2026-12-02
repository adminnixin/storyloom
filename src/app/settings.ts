/**
 * The settings screen of the desktop app (providers and models), as plain data.
 * The app's window only shows these views and sends changes back; all the logic is here,
 * in the core, shared with the CLI. Every change is validated like any external input.
 */
import path from "node:path";
import { z } from "zod";
import { loadLLMPrompts } from "../agents/prompts.ts";
import { agentDirs, loadAgent } from "../agents/agent.ts";
import { isEnvSet, loadProjectEnv, saveProjectEnvValue } from "../config/env.ts";
import { formatConfigIssue, loadConfig } from "../config/load.ts";
import {
  addModels,
  addProvider,
  clearRoute,
  editProjectConfig,
  modelChoices,
  probeModelFor,
  providerUses,
  removeModels,
  removeProvider,
  setProviderEnabled,
  updateProvider,
  useModel,
  type ConfigChange,
  type ModelChoice,
  type ModelRef,
} from "../config/manage.ts";
import { loadPresets } from "../config/presets.ts";
import type { StoryloomConfig } from "../config/schema.ts";
import { formatIssue } from "../config/yaml.ts";
import { t } from "../i18n/index.ts";
import { listFileNames } from "../io/fs.ts";
import { loadCapabilityStore } from "../io/capability-cache.ts";
import { fetchProviderModels } from "../llm/catalog.ts";
import type { FetchLike, ListedModel } from "../llm/client.ts";
import { LLMError } from "../llm/errors.ts";
import { probeProvider, type ProbeOutcome } from "../llm/probe.ts";
import { createModelClientFactory, resolveRoute } from "../llm/service.ts";
import type { ApiKind } from "../llm/types.ts";

/** What every app call returns: a value, or error lines in the UI language. */
export type AppResult<T> = { ok: true; value: T } | { ok: false; error: string[] };

export type KeyState = "set" | "missing" | "notNeeded";

export interface ProviderView {
  name: string;
  label: string;
  enabled: boolean;
  baseURL: string;
  api: "responses" | "chat" | "auto";
  apiKeyEnv: string | null;
  /** Whether the key is set. The key itself never leaves the core. */
  key: KeyState;
  models: { id: string; label: string | null; contextWindow: number | null }[];
  /** Where the provider is used ("models.default", "models.routes.writer", …). */
  usedBy: string[];
}

export interface RouteView {
  /** The key in `models.routes`, e.g. "writer". */
  route: string;
  /** The agents that use this route. */
  agents: string[];
  /** True when `models.routes` sets a model for it; otherwise it uses the default. */
  override: boolean;
  provider: string;
  model: string;
}

export interface PresetView {
  id: string;
  label: string;
  baseURL: string;
  api: "responses" | "chat" | "auto";
  needsKey: boolean;
  keyURL: string | null;
}

export interface SettingsView {
  root: string;
  configFile: string;
  providers: ProviderView[];
  defaultModel: ModelRef;
  routes: RouteView[];
  choices: ModelChoice[];
  presets: PresetView[];
}

export interface CheckView {
  model: string;
  api: ApiKind;
  results: ProbeOutcome[];
}

const name = z.string().min(1).max(200);
const providerFields = z.strictObject({
  label: z.string().max(200).nullable().optional(),
  baseURL: z.string().max(2000).optional(),
  api: z.enum(["responses", "chat", "auto"]).optional(),
  apiKeyEnv: z.string().max(200).nullable().optional(),
});

/** A change sent by the app's window. */
export const settingsChangeSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("addProvider"), preset: name, name }),
  z.strictObject({ type: z.literal("removeProvider"), name }),
  z.strictObject({ type: z.literal("enableProvider"), name, enabled: z.boolean() }),
  z.strictObject({ type: z.literal("updateProvider"), name, fields: providerFields }),
  z.strictObject({ type: z.literal("addModels"), provider: name, ids: z.array(name).max(1000) }),
  z.strictObject({ type: z.literal("removeModels"), provider: name, ids: z.array(name).max(1000) }),
  z.strictObject({
    type: z.literal("useModel"),
    provider: name,
    model: name,
    route: name.nullable(),
  }),
  z.strictObject({ type: z.literal("clearRoute"), route: name }),
]);

export type SettingsChange = z.output<typeof settingsChangeSchema>;

export async function readSettings(root: string): Promise<AppResult<SettingsView>> {
  const loaded = await loadConfig(root);
  if (!loaded.ok)
    return {
      ok: false,
      error: [
        t("cli.doctor.configInvalid", { count: loaded.issues.length }),
        ...loaded.issues.map((issue) => formatConfigIssue(issue, loaded.file)),
      ],
    };
  return { ok: true, value: await buildView(root, loaded.file, loaded.config) };
}

export async function changeSettings(
  root: string,
  input: unknown,
): Promise<AppResult<SettingsView>> {
  const parsed = settingsChangeSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: [t("app.error.badRequest")] };
  const changeOrError = await toConfigChange(root, parsed.data);
  if (Array.isArray(changeOrError)) return { ok: false, error: changeOrError };
  const outcome = await editProjectConfig(root, changeOrError);
  if (!outcome.ok) {
    if ("error" in outcome)
      return { ok: false, error: [t(outcome.error.messageKey, outcome.error.vars)] };
    return {
      ok: false,
      error: [
        t("models.error.wouldBreak"),
        ...outcome.issues.map((issue) => formatConfigIssue(issue, outcome.file)),
      ],
    };
  }
  return { ok: true, value: await buildView(root, outcome.file, outcome.config) };
}

/** Saves a provider's API key in `.env`. The key goes in and never comes back out. */
export async function setProviderKey(
  root: string,
  provider: unknown,
  key: unknown,
): Promise<AppResult<SettingsView>> {
  const input = z
    .object({ provider: name, key: z.string().max(4000) })
    .safeParse({ provider, key });
  if (!input.success) return { ok: false, error: [t("app.error.badRequest")] };
  const loaded = await loadConfig(root);
  if (!loaded.ok) return readSettings(root);
  const settings = loaded.config.providers[input.data.provider];
  if (!settings)
    return {
      ok: false,
      error: [t("models.error.unknownProvider", { provider: input.data.provider })],
    };
  if (settings.apiKeyEnv === null)
    return {
      ok: false,
      error: [t("cli.provider.key.notNeededForProvider", { name: input.data.provider })],
    };
  const value = input.data.key.trim();
  if (/[\r\n]/u.test(value)) return { ok: false, error: [t("app.error.badKey")] };
  await saveProjectEnvValue(root, settings.apiKeyEnv, value);
  return { ok: true, value: await buildView(root, loaded.file, loaded.config) };
}

export async function fetchModels(
  root: string,
  provider: unknown,
  options: { fetch?: FetchLike } = {},
): Promise<AppResult<ListedModel[]>> {
  const parsed = name.safeParse(provider);
  if (!parsed.success) return { ok: false, error: [t("app.error.badRequest")] };
  const loaded = await loadConfig(root);
  if (!loaded.ok)
    return { ok: false, error: [t("cli.doctor.configInvalid", { count: loaded.issues.length })] };
  try {
    const env = await loadProjectEnv(root);
    return {
      ok: true,
      value: await fetchProviderModels(loaded.config, env, parsed.data, options),
    };
  } catch (error) {
    return { ok: false, error: [llmErrorLine(error, parsed.data)] };
  }
}

/**
 * Checks that a provider works, like `storyloom doctor` does for one provider: a few tiny
 * calls with `model` (or the first model it can find), saving what the provider supports.
 */
export async function checkProvider(
  root: string,
  provider: unknown,
  model: unknown,
  options: { fetch?: FetchLike } = {},
): Promise<AppResult<CheckView>> {
  const input = z.object({ provider: name, model: name.nullable() }).safeParse({ provider, model });
  if (!input.success) return { ok: false, error: [t("app.error.badRequest")] };
  const loaded = await loadConfig(root);
  if (!loaded.ok)
    return { ok: false, error: [t("cli.doctor.configInvalid", { count: loaded.issues.length })] };
  const { config } = loaded;
  const settings = config.providers[input.data.provider];
  if (!settings)
    return {
      ok: false,
      error: [t("models.error.unknownProvider", { provider: input.data.provider })],
    };
  const chosen = input.data.model ?? probeModelFor(config, input.data.provider);
  if (chosen === null) return { ok: false, error: [t("app.check.noModel")] };
  try {
    const env = await loadProjectEnv(root);
    const prompts = await loadLLMPrompts(root);
    const store = await loadCapabilityStore(root);
    const clientFor = createModelClientFactory({
      config,
      env,
      prompts,
      store,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
    const report = await probeProvider(
      clientFor(input.data.provider, chosen),
      settings,
      prompts,
      store,
    );
    return { ok: true, value: { model: chosen, api: report.api, results: report.results } };
  } catch (error) {
    return { ok: false, error: [llmErrorLine(error, input.data.provider)] };
  }
}

// ---- Helpers ----------------------------------------------------------------------------

async function toConfigChange(
  root: string,
  change: SettingsChange,
): Promise<ConfigChange | string[]> {
  switch (change.type) {
    case "addProvider": {
      const presets = await loadPresets(root);
      if (!presets.ok) return presets.issues.map((issue) => formatIssue(issue, presets.file));
      const preset = presets.presets.find((p) => p.id === change.preset);
      if (!preset)
        return [
          t("models.error.unknownPreset", {
            preset: change.preset,
            presets: presets.presets.map((p) => p.id).join(", "),
          }),
        ];
      return addProvider(preset, change.name);
    }
    case "removeProvider":
      return removeProvider(change.name);
    case "enableProvider":
      return setProviderEnabled(change.name, change.enabled);
    case "updateProvider": {
      const { label, baseURL, api, apiKeyEnv } = change.fields;
      return updateProvider(change.name, {
        ...(label !== undefined ? { label } : {}),
        ...(baseURL !== undefined ? { baseURL } : {}),
        ...(api !== undefined ? { api } : {}),
        ...(apiKeyEnv !== undefined ? { apiKeyEnv } : {}),
      });
    }
    case "addModels":
      return addModels(change.provider, change.ids);
    case "removeModels":
      return removeModels(change.provider, change.ids);
    case "useModel":
      return useModel(
        { provider: change.provider, model: change.model },
        change.route ?? undefined,
      );
    case "clearRoute":
      return clearRoute(change.route);
  }
}

async function buildView(
  root: string,
  configFile: string,
  config: StoryloomConfig,
): Promise<SettingsView> {
  const env = await loadProjectEnv(root);
  const presets = await loadPresets(root);
  const providers: ProviderView[] = Object.entries(config.providers).map(([key, p]) => ({
    name: key,
    label: p.label ?? key,
    enabled: p.enabled,
    baseURL: p.baseURL,
    api: p.api,
    apiKeyEnv: p.apiKeyEnv,
    key: p.apiKeyEnv === null ? "notNeeded" : isEnvSet(env, p.apiKeyEnv) ? "set" : "missing",
    models: p.models.map((m) => ({
      id: m.id,
      label: m.label ?? null,
      contextWindow: m.contextWindow ?? null,
    })),
    usedBy: providerUses(config, key),
  }));
  return {
    root,
    configFile,
    providers,
    defaultModel: { provider: config.models.default.provider, model: config.models.default.model },
    routes: await routeViews(root, config),
    choices: modelChoices(config),
    presets: presets.ok
      ? presets.presets.map((p) => ({
          id: p.id,
          label: p.label,
          baseURL: p.baseURL,
          api: p.api,
          needsKey: p.apiKeyEnv !== null,
          keyURL: p.keyURL ?? null,
        }))
      : [],
  };
}

/** Every route an agent uses (its `route:`), plus routes the config sets for other names. */
async function routeViews(root: string, config: StoryloomConfig): Promise<RouteView[]> {
  const search = { projectRoot: root, promptsLocale: config.prompts.locale };
  const ids = new Set<string>();
  for (const dir of agentDirs(search))
    for (const file of await listFileNames(dir))
      if (file.endsWith(".md")) ids.add(path.basename(file, ".md"));

  const agentsByRoute = new Map<string, string[]>();
  for (const id of [...ids].sort()) {
    try {
      const agent = await loadAgent(id, search);
      agentsByRoute.set(agent.route, [...(agentsByRoute.get(agent.route) ?? []), agent.id]);
    } catch {
      // A broken agent file is reported when it runs; it just has no row here.
    }
  }
  for (const route of Object.keys(config.models.routes))
    if (!agentsByRoute.has(route)) agentsByRoute.set(route, []);

  return [...agentsByRoute.entries()].map(([route, agents]) => {
    const resolved = resolveRoute(config, route);
    return {
      route,
      agents,
      override: Object.hasOwn(config.models.routes, route),
      provider: resolved.providerName,
      model: resolved.model,
    };
  });
}

function llmErrorLine(error: unknown, provider: string): string {
  if (!(error instanceof LLMError)) return t("cli.error.unexpected", { message: String(error) });
  if (error.kind === "missing_key")
    return t("cli.models.fetch.noKey", { name: provider, env: error.message });
  return t(`llm.error.${error.kind}`, { provider, detail: error.message });
}
