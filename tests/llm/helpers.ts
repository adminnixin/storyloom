import { readFile } from "node:fs/promises";
import path from "node:path";
import { loadLLMPrompts, type LLMPrompts } from "../../src/agents/prompts.ts";
import { configSchema, type StoryloomConfig } from "../../src/config/schema.ts";
import { packageRoot } from "../../src/io/paths.ts";
import { createMemoryCapabilityStore, type CapabilityStore } from "../../src/llm/capabilities.ts";
import type { FetchLike } from "../../src/llm/client.ts";
import { createLLMService, createModelClientFactory } from "../../src/llm/service.ts";
import type { TraceEntry, Tracer } from "../../src/llm/trace.ts";
import type { ApiKind } from "../../src/llm/types.ts";

export const TEST_KEY = "sk-test-secret-0123456789";

export async function fixture(name: string): Promise<unknown> {
  return JSON.parse(await readFile(path.join(packageRoot, "tests", "fixtures", name), "utf8"));
}

export interface CapturedRequest {
  url: string;
  method: string;
  headers: Headers;
  /** The parsed JSON body. */
  body: Record<string, unknown>;
}

/** What the fake server answers to one request. */
export type FakeReply =
  | { status?: number; json: unknown; headers?: Record<string, string> }
  | { sse: readonly unknown[]; api: ApiKind; done?: boolean; hang?: boolean }
  | { hang: true }
  | { networkError: true };

/**
 * A fetch that never leaves the machine: it records each request and answers with the next
 * scripted reply, as JSON or as a server-sent event stream.
 */
export function fakeFetch(
  replies: readonly (FakeReply | ((request: CapturedRequest) => FakeReply))[],
): { fetch: FetchLike; requests: CapturedRequest[] } {
  const queue = [...replies];
  const requests: CapturedRequest[] = [];

  const fetch: FetchLike = (input, init) => {
    const request: CapturedRequest = {
      url: input instanceof Request ? input.url : String(input),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body:
        typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {},
    };
    requests.push(request);
    const next = queue.shift();
    if (next === undefined)
      return Promise.reject(new Error(`no fake reply left for ${request.url}`));
    const reply = typeof next === "function" ? next(request) : next;
    const signal = init?.signal ?? undefined;

    if ("networkError" in reply) return Promise.reject(new TypeError("fetch failed"));
    if ("json" in reply) {
      return Promise.resolve(
        new Response(JSON.stringify(reply.json), {
          status: reply.status ?? 200,
          headers: { "content-type": "application/json", ...reply.headers },
        }),
      );
    }
    const stream = "sse" in reply ? reply : { sse: [], api: "chat" as const, hang: true };
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        for (const event of stream.sse)
          controller.enqueue(encoder.encode(sseFrame(event, stream.api)));
        if (stream.hang === true) {
          signal?.addEventListener("abort", () =>
            controller.error(new DOMException("The operation was aborted.", "AbortError")),
          );
          return;
        }
        if (stream.api === "chat" && stream.done !== false)
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    return Promise.resolve(
      new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }),
    );
  };
  return { fetch, requests };
}

/** A completed Responses API reply with this text. */
export function responsesText(text: string): FakeReply {
  return {
    json: {
      id: "resp_t",
      object: "response",
      status: "completed",
      output: [
        {
          id: "msg_t",
          type: "message",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text, annotations: [] }],
        },
      ],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    },
  };
}

/** A Chat Completions reply with this text. */
export function chatText(text: string, finishReason = "stop"): FakeReply {
  return {
    json: {
      id: "chatcmpl-t",
      object: "chat.completion",
      choices: [
        { index: 0, message: { role: "assistant", content: text }, finish_reason: finishReason },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    },
  };
}

/** A Responses API reply that calls one tool. */
export function responsesToolCall(name: string, args: unknown, callId = "call_t"): FakeReply {
  return {
    json: {
      id: "resp_tool",
      object: "response",
      status: "completed",
      output: [
        {
          id: "fc_t",
          type: "function_call",
          status: "completed",
          call_id: callId,
          name,
          arguments: JSON.stringify(args),
        },
      ],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    },
  };
}

/** A Chat Completions reply that calls one tool. */
export function chatToolCall(name: string, args: unknown, callId = "call_t"): FakeReply {
  return {
    json: {
      id: "chatcmpl-tool",
      object: "chat.completion",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              { id: callId, type: "function", function: { name, arguments: JSON.stringify(args) } },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    },
  };
}

/** An HTTP error in the OpenAI error format. */
export function apiError(
  status: number,
  message: string,
  code: string | null = null,
  headers: Record<string, string> = {},
): FakeReply {
  return {
    status,
    headers,
    json: { error: { message, type: "invalid_request_error", param: null, code } },
  };
}

function sseFrame(event: unknown, api: ApiKind): string {
  const data = `data: ${JSON.stringify(event)}\n\n`;
  if (api === "chat") return data;
  const type = (event as { type?: string }).type ?? "message";
  return `event: ${type}\n${data}`;
}

/** A config with one provider called "test". */
export function testConfig(
  provider: Record<string, unknown> = {},
  more: { routes?: Record<string, unknown>; defaultModel?: Record<string, unknown> } = {},
): StoryloomConfig {
  return configSchema.parse({
    providers: {
      test: {
        baseURL: "https://llm.test/v1",
        apiKeyEnv: "TEST_KEY",
        api: "responses",
        ...provider,
      },
    },
    models: {
      default: { provider: "test", model: "test-model", ...more.defaultModel },
      routes: more.routes ?? {},
    },
  });
}

export function memoryTracer(): Tracer & { entries: TraceEntry[] } {
  const entries: TraceEntry[] = [];
  return { entries, record: (entry) => void entries.push(entry) };
}

let prompts: LLMPrompts | undefined;
export async function defaultPrompts(): Promise<LLMPrompts> {
  prompts ??= await loadLLMPrompts(undefined);
  return prompts;
}

export interface Harness {
  config: StoryloomConfig;
  store: CapabilityStore;
  tracer: ReturnType<typeof memoryTracer>;
  requests: CapturedRequest[];
  sleeps: number[];
  warnings: { key: string; vars: Readonly<Record<string, string | number>> }[];
}

/** Everything a test needs, wired to a fake server: no real network, no real waiting. */
export async function harness(
  replies: Parameters<typeof fakeFetch>[0],
  config: StoryloomConfig = testConfig(),
  store: CapabilityStore = createMemoryCapabilityStore(),
) {
  const { fetch, requests } = fakeFetch(replies);
  const tracer = memoryTracer();
  const sleeps: number[] = [];
  const warnings: Harness["warnings"] = [];
  const options = {
    config,
    env: { TEST_KEY },
    prompts: await defaultPrompts(),
    store,
    tracer,
    fetch,
    sleep: (ms: number) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    random: () => 0.5,
    warn: (key: string, vars: Readonly<Record<string, string | number>>) =>
      void warnings.push({ key, vars }),
  };
  return {
    llm: createLLMService(options),
    clientFor: createModelClientFactory(options),
    config,
    store,
    tracer,
    requests,
    sleeps,
    warnings,
  };
}
