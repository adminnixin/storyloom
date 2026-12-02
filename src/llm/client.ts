/**
 * The ONLY module that talks to the `openai` SDK at runtime. Everything else in the app
 * goes through the `Transport` interface below, so swapping or faking the SDK is easy.
 */
import OpenAI, {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError,
} from "openai";
import type {
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionCreateParamsStreaming,
} from "openai/resources/chat/completions";
import type {
  ResponseCreateParamsNonStreaming,
  ResponseCreateParamsStreaming,
} from "openai/resources/responses/responses";
import { kindForStatus, LLMError } from "./errors.ts";
import type { ApiKind } from "./types.ts";

export type WireBody = Record<string, unknown>;

/** One API of one provider. `create` returns the raw JSON; `stream` the raw events. */
export interface Transport {
  readonly api: ApiKind;
  create(body: WireBody, signal: AbortSignal): Promise<unknown>;
  stream(body: WireBody, signal: AbortSignal): Promise<AsyncIterable<unknown>>;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface ClientOptions {
  provider: string;
  baseURL: string;
  /** null when the provider needs no key. */
  apiKey: string | null;
  timeoutMs: number;
  /** Tests pass a fake fetch so no request leaves the machine. */
  fetch?: FetchLike;
}

/** Local servers need no key, but the SDK insists on one; they ignore this header. */
const NO_KEY = "not-needed";

function createSdk(options: ClientOptions): OpenAI {
  return new OpenAI({
    baseURL: options.baseURL,
    apiKey: options.apiKey ?? NO_KEY,
    // Never pick up OpenAI-specific settings from the environment for another vendor.
    adminAPIKey: null,
    organization: null,
    project: null,
    webhookSecret: null,
    // We retry ourselves (src/llm/retry.ts) so the policy is the same for both APIs.
    maxRetries: 0,
    timeout: options.timeoutMs,
    logLevel: "off",
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
}

export function createTransports(options: ClientOptions): Record<ApiKind, Transport> {
  const sdk = createSdk(options);
  const { provider } = options;

  const responses: Transport = {
    api: "responses",
    create: (body, signal) =>
      guard(provider, () =>
        sdk.responses.create(body as unknown as ResponseCreateParamsNonStreaming, { signal }),
      ),
    stream: async (body, signal) =>
      guardEvents(
        provider,
        await guard(provider, () =>
          sdk.responses.create(body as unknown as ResponseCreateParamsStreaming, { signal }),
        ),
      ),
  };

  const chat: Transport = {
    api: "chat",
    create: (body, signal) =>
      guard(provider, () =>
        sdk.chat.completions.create(body as unknown as ChatCompletionCreateParamsNonStreaming, {
          signal,
        }),
      ),
    stream: async (body, signal) =>
      guardEvents(
        provider,
        await guard(provider, () =>
          sdk.chat.completions.create(body as unknown as ChatCompletionCreateParamsStreaming, {
            signal,
          }),
        ),
      ),
  };

  return { responses, chat };
}

export interface ListedModel {
  id: string;
  ownedBy: string | null;
}

/** The models a provider offers (`GET /models`). */
export async function listModels(
  options: ClientOptions,
  signal?: AbortSignal,
): Promise<ListedModel[]> {
  const sdk = createSdk(options);
  return guard(options.provider, async () => {
    const models: ListedModel[] = [];
    for await (const model of sdk.models.list(signal ? { signal } : undefined)) {
      const owner = (model as { owned_by?: unknown }).owned_by;
      if (typeof model.id === "string" && model.id !== "")
        models.push({ id: model.id, ownedBy: typeof owner === "string" ? owner : null });
    }
    return models;
  });
}

async function guard<T>(provider: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw toLLMError(error, provider);
  }
}

async function* guardEvents(
  provider: string,
  events: AsyncIterable<unknown>,
): AsyncIterable<unknown> {
  try {
    yield* events;
  } catch (error) {
    throw toLLMError(error, provider);
  }
}

/** Maps SDK and network errors to LLMError kinds. */
export function toLLMError(error: unknown, provider: string): LLMError {
  if (error instanceof LLMError) {
    error.provider ??= provider;
    return error;
  }
  const options = { provider, cause: error };
  if (error instanceof APIUserAbortError) return new LLMError("aborted", error.message, options);
  if (error instanceof APIConnectionTimeoutError)
    return new LLMError("timeout", error.message, options);
  if (error instanceof APIConnectionError) return new LLMError("network", error.message, options);
  if (error instanceof APIError) {
    const status = error.status as number | undefined;
    const { code } = error;
    const headers = error.headers as Headers | undefined;
    // No status means the server sent an error in the middle of a stream.
    if (status === undefined) return new LLMError("server", error.message, options);
    return new LLMError(kindForStatus(status, error.message, code), error.message, {
      ...options,
      status,
      retryAfterMs: retryAfterMs(headers),
    });
  }
  if (error instanceof Error && error.name === "AbortError")
    return new LLMError("aborted", error.message, options);
  return new LLMError("unknown", error instanceof Error ? error.message : String(error), options);
}

function retryAfterMs(headers: Headers | undefined): number | undefined {
  const ms = Number(headers?.get("retry-after-ms"));
  if (Number.isFinite(ms) && ms > 0) return ms;
  const value = headers?.get("retry-after");
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}
