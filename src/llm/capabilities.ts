import { createHash } from "node:crypto";
import type { ProviderCapabilities, ProviderConfig } from "../config/schema.ts";
import type { ApiKind } from "./types.ts";

/** What one provider supports. Each request parameter is sent only when its flag is true. */
export interface Capabilities {
  jsonSchema: boolean;
  jsonObject: boolean;
  streaming: boolean;
  /** Chat only: `stream_options.include_usage`. */
  streamUsage: boolean;
  temperature: boolean;
  reasoningEffort: boolean;
  store: boolean;
  tools: boolean;
  maxTokensParam: "max_completion_tokens" | "max_tokens";
  systemRole: "system" | "developer";
}

/** What `doctor` learned about a provider, saved in `.storyloom/capabilities.json`. */
export interface CachedProvider {
  api?: ApiKind;
  model?: string;
  probedAt?: string;
  capabilities?: Partial<Capabilities>;
}

export const CAPABILITY_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Include request-affecting configuration; never persist keys or vendor options verbatim. */
export function capabilityCacheKey(
  providerName: string,
  provider: ProviderConfig,
  model: string,
  api: ApiKind | "auto",
): string {
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        provider.baseURL.replace(/\/+$/u, ""),
        provider.api,
        provider.apiKeyEnv,
        provider.capabilities,
        provider.extraBody,
      ]),
    )
    .digest("hex");
  return JSON.stringify([providerName, fingerprint, model, api]);
}

export function freshCapabilities(entry: CachedProvider | undefined): CachedProvider | undefined {
  const age = Date.now() - Date.parse(entry?.probedAt ?? "");
  return age >= 0 && age < CAPABILITY_TTL_MS ? entry : undefined;
}

/** Storage for learned capabilities. The file-backed version lives in src/io/. */
export interface CapabilityStore {
  get(provider: string): CachedProvider | undefined;
  set(provider: string, entry: CachedProvider): Promise<void>;
}

/** A store that forgets everything; used by tests and when there is no project folder. */
export function createMemoryCapabilityStore(
  initial: Record<string, CachedProvider> = {},
): CapabilityStore {
  const entries = new Map(Object.entries(initial));
  return {
    get: (provider) => entries.get(provider),
    set: (provider, entry) => {
      entries.set(provider, entry);
      return Promise.resolve();
    },
  };
}

/**
 * Starting points before `doctor` has probed anything. The Responses API defines `store`,
 * so it is on there (we always send `store: false`); for Chat it is off, because many
 * compatible servers reject unknown fields.
 */
export function defaultCapabilities(api: ApiKind): Capabilities {
  return {
    jsonSchema: true,
    jsonObject: true,
    streaming: true,
    streamUsage: api === "chat",
    temperature: true,
    reasoningEffort: true,
    store: api === "responses",
    tools: true,
    maxTokensParam: "max_completion_tokens",
    systemRole: "system",
  };
}

/** The config wins over what `doctor` learned, which wins over the defaults. */
export function resolveCapabilities(
  api: ApiKind,
  cached: Partial<Capabilities> | undefined,
  overrides: ProviderCapabilities | undefined,
): Capabilities {
  const result = { ...defaultCapabilities(api) };
  for (const source of [cached ?? {}, overrides ?? {}]) {
    for (const [key, value] of Object.entries(source)) {
      if (value !== undefined) Object.assign(result, { [key]: value });
    }
  }
  return result;
}
