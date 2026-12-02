import type { ProviderConfig } from "../config/schema.ts";
import {
  capabilityCacheKey,
  freshCapabilities,
  resolveCapabilities,
  type Capabilities,
  type CapabilityStore,
} from "./capabilities.ts";
import { buildChatBody, parseChatChunk, parseChatResult } from "./chat.ts";
import { toLLMError, type Transport } from "./client.ts";
import { LLMError } from "./errors.ts";
import { assertRequestBudget, type RequestBudget } from "./budget.ts";
import type { Semaphore } from "./limit.ts";
import {
  buildResponsesBody,
  createResponsesStreamState,
  parseResponsesEvent,
  parseResponsesResult,
} from "./responses.ts";
import { DEFAULT_BACKOFF, withRetry, type Sleep } from "./retry.ts";
import { collectStream } from "./stream.ts";
import { redactSecrets, type TraceEntry, type Tracer } from "./trace.ts";
import {
  addUsage,
  type ApiKind,
  type FinishReason,
  type LLMRequest,
  type LLMResult,
  type OutputFormat,
  type ParsedResult,
  type Warn,
  type WireRequest,
} from "./types.ts";

/** At most this many "continue from here" calls when an answer is cut off. */
const MAX_CONTINUATIONS = 2;

export interface ModelClientOptions {
  budget?: RequestBudget;
  providerName: string;
  provider: ProviderConfig;
  model: string;
  /** The project's `privacy.store` setting. */
  privacyStore: boolean;
  transports: Record<ApiKind, Transport>;
  store: CapabilityStore;
  semaphore: Semaphore;
  tracer?: Tracer | undefined;
  /** API keys in use; scrubbed from traces and error messages. */
  secrets: readonly string[];
  /** The rendered "continue from here" prompt. Without it, cut-off answers stay cut off. */
  continuePrompt?: string | undefined;
  warn?: Warn | undefined;
  sleep?: Sleep | undefined;
  random?: (() => number) | undefined;
}

export interface CallOptions {
  agent?: string | undefined;
  /** Why the call is made; recorded in the trace. */
  purpose: string;
  format?: OutputFormat;
  /** Force one API instead of the configured or detected one (probes). */
  api?: ApiKind;
  /** Use exactly these capabilities (probes). */
  capabilities?: Capabilities;
  maxRetries?: number;
  /** Make "continue" calls when the answer is cut off. Off for JSON. */
  continueOnLength?: boolean;
}

/** Calls one model of one provider, with capability checks, retries, streaming and tracing. */
export class ModelClient {
  readonly #options: ModelClientOptions;
  #warnedKeys = false;

  constructor(options: ModelClientOptions) {
    this.#options = options;
  }

  get providerName(): string {
    return this.#options.providerName;
  }

  get model(): string {
    return this.#options.model;
  }

  /** The API this provider uses, if already known (from config or the cache). */
  knownApi(): ApiKind | undefined {
    const configured = this.#options.provider.api;
    if (configured !== "auto") return configured;
    return freshCapabilities(this.#options.store.get(this.cacheKey("auto")))?.api;
  }

  cacheKey(api: ApiKind | "auto"): string {
    return capabilityCacheKey(this.providerName, this.#options.provider, this.model, api);
  }

  capabilities(api: ApiKind): Capabilities {
    const cached = freshCapabilities(this.#options.store.get(this.cacheKey(api)));
    const learned =
      cached?.api === undefined || cached.api === api ? cached?.capabilities : undefined;
    return resolveCapabilities(api, learned, this.#options.provider.capabilities);
  }

  /**
   * Runs one request. With `api: auto` and nothing cached yet, tries the Responses API first
   * and falls back to Chat on 404, 405 or an "unsupported" error, then caches the winner.
   */
  async call(request: LLMRequest, options: CallOptions): Promise<LLMResult> {
    const api = options.api ?? this.knownApi();
    if (api !== undefined) return this.#callWithContinuation(api, request, options);

    try {
      const result = await this.#callWithContinuation("responses", request, options);
      await this.#rememberApi("responses");
      return result;
    } catch (error) {
      if (
        !(error instanceof LLMError) ||
        (error.kind !== "not_found" && error.kind !== "unsupported")
      )
        throw error;
    }
    const result = await this.#callWithContinuation("chat", request, options);
    await this.#rememberApi("chat");
    return result;
  }

  async #rememberApi(api: ApiKind): Promise<void> {
    const { store } = this.#options;
    await store.set(this.cacheKey("auto"), {
      api,
      model: this.model,
      probedAt: new Date().toISOString(),
    });
  }

  async #callWithContinuation(
    api: ApiKind,
    request: LLMRequest,
    options: CallOptions,
  ): Promise<LLMResult> {
    const first = await this.#callOnce(api, request, options);
    const { continuePrompt } = this.#options;
    if (
      first.finishReason !== "length" ||
      options.continueOnLength !== true ||
      !continuePrompt ||
      (request.tools?.length ?? 0) > 0 ||
      (first.toolCalls?.length ?? 0) > 0
    )
      return first;

    let text = first.text;
    let usage = first.usage;
    let finishReason: FinishReason = first.finishReason;
    const raws: unknown[] = [first.raw];
    for (let round = 0; round < MAX_CONTINUATIONS && finishReason === "length"; round++) {
      const next = await this.#callOnce(
        api,
        {
          ...request,
          messages: [
            ...request.messages,
            { role: "assistant", content: text },
            { role: "user", content: continuePrompt },
          ],
        },
        { ...options, purpose: "continue" },
      );
      text += next.text;
      usage = addUsage(usage, next.usage);
      finishReason = next.finishReason;
      raws.push(next.raw);
    }
    return { ...first, text, finishReason, raw: raws, ...(usage ? { usage } : {}) };
  }

  async #callOnce(api: ApiKind, request: LLMRequest, options: CallOptions): Promise<LLMResult> {
    if (request.maxOutputTokens === undefined && this.#options.budget)
      request = { ...request, maxOutputTokens: this.#options.budget.defaultOutput };
    const caps = options.capabilities ?? this.capabilities(api);
    const format = options.format ?? { type: "text" };
    if (format.type === "json_schema" && !caps.jsonSchema)
      throw new LLMError("unsupported", "JSON schema output is turned off for this provider");
    if (format.type === "json_object" && !caps.jsonObject)
      throw new LLMError("unsupported", "JSON mode is turned off for this provider");

    const wire: WireRequest = {
      model: this.#options.model,
      messages: request.messages,
      format,
      store: this.#options.privacyStore,
      ...(request.system !== undefined ? { system: request.system } : {}),
      ...(request.maxOutputTokens !== undefined
        ? { maxOutputTokens: request.maxOutputTokens }
        : {}),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(request.reasoningEffort !== undefined
        ? { reasoningEffort: request.reasoningEffort }
        : {}),
      ...(request.turns !== undefined ? { turns: request.turns } : {}),
      ...(request.tools !== undefined ? { tools: request.tools } : {}),
    };
    // Tool calls arrive whole, not streamed: one more code path is not worth it.
    const usesTools = (request.tools?.length ?? 0) > 0;
    const stream = request.stream === true && caps.streaming && !usesTools;
    const result = await this.#withRetries(api, wire, caps, stream, request, options);

    // Some servers stream only a usage report and no text: ask once more without streaming.
    if (stream && result.text === "" && result.usage !== undefined) {
      const again = await this.#withRetries(api, wire, caps, false, request, {
        ...options,
        purpose: `${options.purpose}:no-stream`,
      });
      const usage = addUsage(result.usage, again.usage);
      return { ...again, ...(usage ? { usage } : {}) };
    }
    return result;
  }

  #withRetries(
    api: ApiKind,
    wire: WireRequest,
    caps: Capabilities,
    stream: boolean,
    request: LLMRequest,
    options: CallOptions,
  ): Promise<LLMResult> {
    const { provider, semaphore } = this.#options;
    return withRetry(
      (attempt) =>
        semaphore.run(() => this.#attempt(api, wire, caps, stream, request, options, attempt)),
      {
        policy: { ...DEFAULT_BACKOFF, maxRetries: options.maxRetries ?? provider.maxRetries },
        signal: request.signal,
        ...(this.#options.sleep ? { sleep: this.#options.sleep } : {}),
        ...(this.#options.random ? { random: this.#options.random } : {}),
      },
    );
  }

  async #attempt(
    api: ApiKind,
    wire: WireRequest,
    caps: Capabilities,
    stream: boolean,
    request: LLMRequest,
    options: CallOptions,
    attempt: number,
  ): Promise<LLMResult> {
    const { provider, providerName, transports } = this.#options;
    const build = api === "responses" ? buildResponsesBody : buildChatBody;
    const { body, ignoredKeys } = build(wire, caps, provider.extraBody, stream);
    this.#warnIgnoredKeys(ignoredKeys);
    if (this.#options.budget) {
      const limits = [body.max_output_tokens, body.max_completion_tokens, body.max_tokens].filter(
        (value): value is number =>
          typeof value === "number" && Number.isFinite(value) && value > 0,
      );
      assertRequestBudget(
        body,
        Math.max(wire.maxOutputTokens ?? this.#options.budget.defaultOutput, ...limits),
        this.#options.budget,
      );
    }

    const controller = new AbortController();
    const signal = request.signal
      ? AbortSignal.any([request.signal, controller.signal])
      : controller.signal;
    const started = performance.now();
    const base = {
      agent: options.agent,
      purpose: options.purpose,
      api,
      stream,
      attempt,
      params: body,
    };

    try {
      let parsed: ParsedResult;
      let raw: unknown;
      if (stream) {
        const events = await transports[api].stream(body, signal);
        const state = createResponsesStreamState();
        const outcome = await collectStream(events, {
          firstTokenMs: provider.timeouts.firstTokenMs,
          idleMs: provider.timeouts.idleMs,
          parse:
            api === "responses" ? (event) => parseResponsesEvent(event, state) : parseChatChunk,
          endsWithEvent: api === "responses",
          abort: () => controller.abort(),
          onDelta: request.onDelta,
        });
        parsed = outcome.result;
        raw = outcome.raw;
      } else {
        raw = await transports[api].create(body, signal);
        parsed = api === "responses" ? parseResponsesResult(raw) : parseChatResult(raw);
      }
      await this.#trace({
        ...base,
        latencyMs: performance.now() - started,
        finishReason: parsed.finishReason,
        ...(parsed.usage ? { usage: parsed.usage } : {}),
        raw,
      });
      const { native, ...result } = parsed;
      const turn =
        (request.tools?.length ?? 0) > 0
          ? {
              type: "assistant" as const,
              content: parsed.text,
              toolCalls: parsed.toolCalls ?? [],
              ...(native ? { native } : {}),
            }
          : undefined;
      return {
        ...result,
        api,
        raw,
        provider: providerName,
        model: this.#options.model,
        ...(turn ? { turn } : {}),
      };
    } catch (error) {
      const failure = toLLMError(error, providerName);
      failure.message = redactSecrets(failure.message, this.#options.secrets);
      await this.#trace({
        ...base,
        latencyMs: performance.now() - started,
        error: { kind: failure.kind, message: failure.message, status: failure.status },
      });
      throw failure;
    }
  }

  async #trace(entry: Omit<TraceEntry, "time" | "provider" | "model">): Promise<void> {
    const { tracer, secrets, providerName, model, warn } = this.#options;
    if (!tracer) return;
    const full: TraceEntry = {
      time: new Date().toISOString(),
      provider: providerName,
      model,
      ...entry,
    };
    try {
      await tracer.record(redactSecrets(full, secrets));
    } catch (error) {
      warn?.("llm.warn.traceFailed", {
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }

  #warnIgnoredKeys(keys: readonly string[]): void {
    if (keys.length === 0 || this.#warnedKeys) return;
    this.#warnedKeys = true;
    for (const key of keys)
      this.#options.warn?.("llm.warn.reservedExtraBodyKey", {
        provider: this.#options.providerName,
        key,
      });
  }
}
