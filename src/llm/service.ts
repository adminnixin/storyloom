import type { z } from "zod";
import type { LLMPrompts } from "../agents/prompts.ts";
import { renderTemplate } from "../agents/template.ts";
import { isEnvSet } from "../config/env.ts";
import type { ModelRoute, StoryloomConfig } from "../config/schema.ts";
import { createMemoryCapabilityStore, type CapabilityStore } from "./capabilities.ts";
import { createTransports, type FetchLike, type Transport } from "./client.ts";
import { LLMError } from "./errors.ts";
import { requestBudget } from "./budget.ts";
import { Semaphore } from "./limit.ts";
import { ModelClient } from "./model.ts";
import type { Sleep } from "./retry.ts";
import {
  anyJson,
  runLadder,
  strictProblems,
  toJsonSchema,
  zodValidator,
  type LadderResult,
  type Validator,
} from "./structured.ts";
import type { Tracer } from "./trace.ts";
import type { ApiKind, JSONSchema, LLMRequest, LLMResult, Warn } from "./types.ts";

/** A request from an agent. */
export interface LLMCall extends LLMRequest {
  /** The agent id; it names trace entries and is the route key unless `route` is set. */
  agent: string;
  /** Key in `models.routes`. Anything the route leaves unset comes from `models.default`. */
  route?: string;
}

export type StructuredResult<T> = LadderResult<T>;

/** What agents and pipeline steps use. FakeLLM implements the same interface. */
export interface LLMService {
  complete(call: LLMCall): Promise<LLMResult>;
  /** Runs the structured-output ladder and returns a value that passed `schema`. */
  completeJson<T>(
    call: LLMCall,
    schema: z.ZodType<T>,
    options?: { name?: string },
  ): Promise<StructuredResult<T>>;
}

export interface LLMServiceOptions {
  config: StoryloomConfig;
  env: NodeJS.ProcessEnv;
  prompts: LLMPrompts;
  store?: CapabilityStore;
  tracer?: Tracer;
  warn?: Warn;
  /** Tests pass a fake fetch; nothing leaves the machine. */
  fetch?: FetchLike;
  sleep?: Sleep;
  random?: () => number;
}

type ModelSettings = Pick<ModelRoute, "temperature" | "reasoningEffort" | "maxOutputTokens">;

export interface ResolvedRoute {
  routeKey: string;
  providerName: string;
  model: string;
  /** What the route sets itself. These beat the agent's own settings. */
  route: ModelSettings;
  /** What `models.default` sets. The agent's own settings beat these. */
  fallback: ModelSettings;
}

export function resolveRoute(config: StoryloomConfig, routeKey: string): ResolvedRoute {
  const base = config.models.default;
  const route = Object.hasOwn(config.models.routes, routeKey)
    ? config.models.routes[routeKey]
    : undefined;
  return {
    routeKey,
    providerName: route?.provider ?? base.provider,
    model: route?.model ?? base.model,
    route: settingsOf(route),
    fallback: settingsOf(base),
  };
}

function settingsOf(source: ModelSettings | undefined): ModelSettings {
  const settings: ModelSettings = {};
  if (source?.temperature !== undefined) settings.temperature = source.temperature;
  if (source?.reasoningEffort !== undefined) settings.reasoningEffort = source.reasoningEffort;
  if (source?.maxOutputTokens !== undefined) settings.maxOutputTokens = source.maxOutputTokens;
  return settings;
}

export type ModelClientFactory = (providerName: string, model: string) => ModelClient;

/**
 * Builds model clients that share one SDK client and one concurrency limit per provider.
 * Throws `missing_key` when the provider's key variable is not set.
 */
export function createModelClientFactory(options: LLMServiceOptions): ModelClientFactory {
  const { config, env } = options;
  const store = options.store ?? createMemoryCapabilityStore();
  const secrets = collectSecrets(config, env);
  const continuePrompt = renderTemplate(options.prompts.continue, {});
  const shared = new Map<
    string,
    { transports: Record<ApiKind, Transport>; semaphore: Semaphore }
  >();
  const clients = new Map<string, ModelClient>();

  return (providerName, model) => {
    const cacheKey = JSON.stringify([providerName, model]);
    const existing = clients.get(cacheKey);
    if (existing) return existing;

    const provider = config.providers[providerName];
    if (provider === undefined)
      throw new LLMError("bad_request", `unknown provider "${providerName}"`);
    let apiKey: string | null = null;
    if (provider.apiKeyEnv !== null) {
      if (!isEnvSet(env, provider.apiKeyEnv))
        throw new LLMError("missing_key", provider.apiKeyEnv, { provider: providerName });
      apiKey = env[provider.apiKeyEnv] ?? null;
    }

    let parts = shared.get(providerName);
    if (!parts) {
      parts = {
        transports: createTransports({
          provider: providerName,
          baseURL: provider.baseURL,
          apiKey,
          timeoutMs: provider.timeouts.requestMs,
          ...(options.fetch ? { fetch: options.fetch } : {}),
        }),
        semaphore: new Semaphore(provider.maxConcurrent),
      };
      shared.set(providerName, parts);
    }

    const client = new ModelClient({
      budget: requestBudget(config, providerName, model),
      providerName,
      provider,
      model,
      privacyStore: config.privacy.store,
      transports: parts.transports,
      store,
      semaphore: parts.semaphore,
      tracer: options.tracer,
      secrets,
      continuePrompt,
      warn: options.warn,
      sleep: options.sleep,
      random: options.random,
    });
    clients.set(cacheKey, client);
    return client;
  };
}

export function createLLMService(options: LLMServiceOptions): LLMService {
  const clientFor = createModelClientFactory(options);
  const { config, prompts } = options;

  const prepare = (call: LLMCall): { client: ModelClient; request: LLMRequest } => {
    const resolved = resolveRoute(config, call.route ?? call.agent);
    const { agent: _agent, route: _route, ...request } = call;
    const pick = <K extends keyof ModelSettings>(key: K): ModelSettings[K] =>
      resolved.route[key] ?? request[key] ?? resolved.fallback[key];
    return {
      client: clientFor(resolved.providerName, resolved.model),
      request: {
        ...request,
        temperature: pick("temperature"),
        reasoningEffort: pick("reasoningEffort"),
        maxOutputTokens: pick("maxOutputTokens"),
      },
    };
  };

  const runJson = <T>(
    call: LLMCall,
    schema: JSONSchema,
    name: string,
    strict: boolean,
    validate: Validator<T>,
  ): Promise<LadderResult<T>> => {
    const { client, request } = prepare(call);
    return runLadder({
      // Before `auto` detection has run, plan with the Responses defaults; the client
      // re-checks per API and refuses a format the chosen API cannot do.
      caps: client.capabilities(client.knownApi() ?? "responses"),
      name: wireName(name),
      schema,
      strict,
      system: request.system,
      messages: request.messages,
      validate,
      instructions: renderTemplate(prompts.jsonInstructions, { schema }),
      repairPrompt: (errors) => renderTemplate(prompts.jsonRepair, { errors, schema }),
      call: (step) =>
        client.call(
          { ...request, system: step.system, messages: step.messages },
          { agent: call.agent, purpose: `json:${step.rung}`, format: step.format },
        ),
    });
  };

  return {
    async complete(call) {
      if (call.json) {
        const { name, schema } = call.json;
        const strict = call.json.strict ?? strictProblems(schema).length === 0;
        return (await runJson(call, schema, name, strict, anyJson)).result;
      }
      const { client, request } = prepare(call);
      return client.call(request, {
        agent: call.agent,
        purpose: "complete",
        continueOnLength: true,
      });
    },
    completeJson(call, schema, jsonOptions) {
      const jsonSchema = toJsonSchema(schema);
      const strict = strictProblems(jsonSchema).length === 0;
      const name = jsonOptions?.name ?? call.json?.name ?? `${call.agent}_output`;
      return runJson(call, jsonSchema, name, strict, zodValidator(schema));
    },
  };
}

/** Names in `json_schema` formats may only use letters, digits, `_` and `-`. */
function wireName(name: string): string {
  return name.replace(/[^A-Za-z0-9_-]/gu, "_").slice(0, 64) || "output";
}

function collectSecrets(config: StoryloomConfig, env: NodeJS.ProcessEnv): string[] {
  const secrets: string[] = [];
  for (const provider of Object.values(config.providers)) {
    const value = provider.apiKeyEnv === null ? undefined : env[provider.apiKeyEnv];
    if (value) secrets.push(value);
  }
  return secrets;
}
