/** Asking a provider which models it offers. */
import { isEnvSet } from "../config/env.ts";
import type { StoryloomConfig } from "../config/schema.ts";
import { listModels, type FetchLike, type ListedModel } from "./client.ts";
import { LLMError } from "./errors.ts";
import { redactSecrets } from "./trace.ts";

export interface FetchModelsOptions {
  /** Tests pass a fake fetch; nothing leaves the machine. */
  fetch?: FetchLike;
  signal?: AbortSignal;
}

/** The provider's models, sorted by id. Throws LLMError (e.g. `missing_key`, `auth`). */
export async function fetchProviderModels(
  config: StoryloomConfig,
  env: NodeJS.ProcessEnv,
  providerName: string,
  options: FetchModelsOptions = {},
): Promise<ListedModel[]> {
  const provider = config.providers[providerName];
  if (provider === undefined)
    throw new LLMError("bad_request", `unknown provider "${providerName}"`);
  let apiKey: string | null = null;
  if (provider.apiKeyEnv !== null) {
    if (!isEnvSet(env, provider.apiKeyEnv))
      throw new LLMError("missing_key", provider.apiKeyEnv, { provider: providerName });
    apiKey = env[provider.apiKeyEnv] ?? null;
  }
  try {
    const models = await listModels(
      {
        provider: providerName,
        baseURL: provider.baseURL,
        apiKey,
        timeoutMs: Math.min(provider.timeouts.requestMs, 60_000),
        ...(options.fetch ? { fetch: options.fetch } : {}),
      },
      options.signal,
    );
    const collator = new Intl.Collator(undefined, { numeric: true });
    return models.sort((a, b) => collator.compare(a.id, b.id));
  } catch (error) {
    if (error instanceof LLMError && apiKey !== null)
      error.message = redactSecrets(error.message, [apiKey]);
    throw error;
  }
}
