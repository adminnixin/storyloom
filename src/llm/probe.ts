/**
 * Live probes for `storyloom doctor`: small real calls that find out what a provider accepts.
 * A probe that the server refuses (400, unsupported) means "no"; any other error is reported
 * and leaves that flag unknown, so a network blip never turns a feature off.
 */
import type { LLMPrompts } from "../agents/prompts.ts";
import { renderTemplate } from "../agents/template.ts";
import type { ProviderConfig } from "../config/schema.ts";
import type { Capabilities, CapabilityStore } from "./capabilities.ts";
import { isRejection, LLMError } from "./errors.ts";
import type { CallOptions, ModelClient } from "./model.ts";
import { checkJson, type Validator } from "./structured.ts";
import type { ApiKind, LLMRequest, LLMResult, OutputFormat } from "./types.ts";

export type ProbeName =
  | "text"
  | "maxTokensParam"
  | "store"
  | "temperature"
  | "reasoningEffort"
  | "jsonSchema"
  | "jsonObject"
  | "streaming"
  | "streamUsage"
  | "tools";

export interface ProbeOutcome {
  name: ProbeName;
  /** true/false, or the parameter name for `maxTokensParam`; "error" when unknown. */
  value: boolean | string;
  detail?: string;
}

export interface ProbeReport {
  provider: string;
  model: string;
  api: ApiKind;
  results: ProbeOutcome[];
  capabilities: Partial<Capabilities>;
}

/** Every optional feature off: the smallest request a server can accept. */
const MINIMAL: Capabilities = {
  jsonSchema: false,
  jsonObject: false,
  streaming: false,
  streamUsage: false,
  temperature: false,
  reasoningEffort: false,
  store: false,
  tools: false,
  maxTokensParam: "max_completion_tokens",
  systemRole: "system",
};

const TEXT_TOKENS = 256;
/** Reasoning models spend tokens before answering; JSON probes need room for a full reply. */
const JSON_TOKENS = 2048;

const PROBE_SCHEMA = {
  type: "object",
  properties: { ok: { type: "boolean" } },
  required: ["ok"],
  additionalProperties: false,
};

const probeValidator: Validator<{ ok: boolean }> = (value) =>
  value !== null && typeof value === "object" && typeof (value as { ok?: unknown }).ok === "boolean"
    ? { ok: true, value: value as { ok: boolean } }
    : { ok: false, problems: 'expected an object with a boolean "ok" field' };

export async function probeProvider(
  client: ModelClient,
  provider: ProviderConfig,
  prompts: LLMPrompts,
  store: CapabilityStore,
): Promise<ProbeReport> {
  const results: ProbeOutcome[] = [];
  const learned: Partial<Capabilities> = {};
  const record = (name: ProbeName, value: boolean | string, detail?: string): void => {
    results.push({ name, value, ...(detail === undefined ? {} : { detail }) });
  };
  const systemRole = provider.capabilities.systemRole ?? MINIMAL.systemRole;

  const call = (
    api: ApiKind,
    name: string,
    caps: Capabilities,
    request: Partial<LLMRequest> & { prompt: string },
    format?: OutputFormat,
  ): Promise<LLMResult> => {
    const { prompt, ...rest } = request;
    const options: CallOptions = {
      purpose: `probe:${name}`,
      api,
      capabilities: caps,
      maxRetries: 0,
    };
    if (format) options.format = format;
    return client.call(
      { maxOutputTokens: TEXT_TOKENS, ...rest, messages: [{ role: "user", content: prompt }] },
      options,
    );
  };

  // 1. The base call: picks the API (for `auto`), the max-tokens parameter and `store`.
  const candidates: ApiKind[] = provider.api === "auto" ? ["responses", "chat"] : [provider.api];
  let api: ApiKind | undefined;
  let base: Capabilities = { ...MINIMAL, systemRole };
  for (const candidate of candidates) {
    try {
      base = await findBase(candidate);
      api = candidate;
      break;
    } catch (error) {
      const apiMissing =
        error instanceof LLMError && (error.kind === "not_found" || error.kind === "unsupported");
      if (candidate === "responses" && candidates.length > 1 && apiMissing) continue;
      throw error;
    }
  }
  if (api === undefined) throw new LLMError("unsupported", "no API answered");
  const chosen: ApiKind = api;

  async function findBase(candidate: ApiKind): Promise<Capabilities> {
    const text = { prompt: prompts.probeText };
    if (candidate === "responses") {
      // We always send `store: false` to the Responses API, so it must be accepted.
      const withStore = { ...MINIMAL, systemRole, store: true };
      try {
        await call(candidate, "text", withStore, text);
        return withStore;
      } catch (error) {
        if (!isRejection(error)) throw error;
      }
      await call(candidate, "text", { ...MINIMAL, systemRole }, text);
      return { ...MINIMAL, systemRole };
    }
    const modern = { ...MINIMAL, systemRole };
    try {
      await call(candidate, "text", modern, text);
      return modern;
    } catch (error) {
      if (!isRejection(error)) throw error;
    }
    const legacy: Capabilities = { ...modern, maxTokensParam: "max_tokens" };
    await call(candidate, "text", legacy, text);
    return legacy;
  }

  record("text", true);
  if (chosen === "chat") {
    learned.maxTokensParam = base.maxTokensParam;
    record("maxTokensParam", base.maxTokensParam);
  } else {
    learned.store = base.store;
    record("store", base.store);
  }

  /** Runs one probe: true if accepted (and `check` passes), false if refused. */
  const feature = async (
    name: ProbeName,
    run: () => Promise<boolean>,
  ): Promise<boolean | undefined> => {
    try {
      const value = await run();
      record(name, value, value ? undefined : "ignored");
      return value;
    } catch (error) {
      if (isRejection(error)) {
        record(name, false, error.message);
        return false;
      }
      record(name, "error", error instanceof Error ? error.message : String(error));
      return undefined;
    }
  };
  const remember = <K extends keyof Capabilities>(key: K, value: Capabilities[K] | undefined) => {
    if (value !== undefined) learned[key] = value;
  };

  // 2. Optional parameters, one at a time on top of the base.
  const textPrompt = { prompt: prompts.probeText };
  remember(
    "temperature",
    await feature("temperature", async () => {
      await call(
        chosen,
        "temperature",
        { ...base, temperature: true },
        { ...textPrompt, temperature: 0 },
      );
      return true;
    }),
  );
  remember(
    "reasoningEffort",
    await feature("reasoningEffort", async () => {
      await call(
        chosen,
        "reasoningEffort",
        { ...base, reasoningEffort: true },
        {
          ...textPrompt,
          reasoningEffort: "low",
        },
      );
      return true;
    }),
  );
  if (chosen === "chat") {
    remember(
      "store",
      await feature("store", async () => {
        await call(chosen, "store", { ...base, store: true }, textPrompt);
        return true;
      }),
    );
  }

  // 3. JSON output. Keep reasoning short when the model allows it.
  const jsonBase: Capabilities = { ...base, reasoningEffort: learned.reasoningEffort === true };
  const jsonRequest = {
    prompt: prompts.probeJson,
    maxOutputTokens: JSON_TOKENS,
    ...(learned.reasoningEffort === true ? { reasoningEffort: "low" } : {}),
  };
  const validJson = (result: LLMResult): boolean => checkJson(result.text, probeValidator).ok;
  remember(
    "jsonSchema",
    await feature("jsonSchema", async () =>
      validJson(
        await call(chosen, "jsonSchema", { ...jsonBase, jsonSchema: true }, jsonRequest, {
          type: "json_schema",
          name: "probe",
          schema: PROBE_SCHEMA,
          strict: true,
        }),
      ),
    ),
  );
  remember(
    "jsonObject",
    await feature("jsonObject", async () =>
      validJson(
        await call(
          chosen,
          "jsonObject",
          { ...jsonBase, jsonObject: true },
          {
            ...jsonRequest,
            system: renderTemplate(prompts.jsonInstructions, { schema: PROBE_SCHEMA }),
          },
          { type: "json_object" },
        ),
      ),
    ),
  );

  // 4. Tool calling: the model must call the one tool it is given.
  remember(
    "tools",
    await feature("tools", async () => {
      const result = await call(
        chosen,
        "tools",
        { ...jsonBase, tools: true },
        {
          ...jsonRequest,
          prompt: prompts.probeTools,
          tools: [
            {
              name: "report",
              description: "Reports whether the probe worked.",
              parameters: PROBE_SCHEMA,
              strict: true,
            },
          ],
        },
      );
      return (result.toolCalls ?? []).some((tool) => tool.name === "report");
    }),
  );

  // 5. Streaming. A stream that yields no text (only usage) does not count.
  const streamOnce = async (withUsage: boolean): Promise<{ deltas: number; result: LLMResult }> => {
    let deltas = 0;
    const result = await call(
      chosen,
      withUsage ? "streamUsage" : "streaming",
      { ...base, streaming: true, streamUsage: withUsage },
      { ...textPrompt, stream: true, onDelta: () => deltas++ },
    );
    return { deltas, result };
  };
  const streamed = (outcome: { deltas: number; result: LLMResult }): boolean =>
    outcome.deltas > 0 || outcome.result.text === "";

  if (chosen === "chat") {
    let usageSupported: boolean | undefined;
    const streaming = await feature("streaming", async () => {
      try {
        const outcome = await streamOnce(true);
        usageSupported = outcome.result.usage !== undefined;
        return streamed(outcome);
      } catch (error) {
        if (!isRejection(error)) throw error;
        usageSupported = false;
        return streamed(await streamOnce(false));
      }
    });
    remember("streaming", streaming);
    if (streaming === true && usageSupported !== undefined) {
      remember("streamUsage", usageSupported);
      record("streamUsage", usageSupported);
    }
  } else {
    remember(
      "streaming",
      await feature("streaming", async () => streamed(await streamOnce(false))),
    );
  }

  const entry = {
    api: chosen,
    model: client.model,
    probedAt: new Date().toISOString(),
    capabilities: learned,
  };
  await store.set(client.cacheKey(chosen), entry);
  if (provider.api === "auto") await store.set(client.cacheKey("auto"), entry);
  return {
    provider: client.providerName,
    model: client.model,
    api: chosen,
    results,
    capabilities: learned,
  };
}
