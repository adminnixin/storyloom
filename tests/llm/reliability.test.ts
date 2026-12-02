import { describe, expect, it } from "vitest";
import { createMemoryCapabilityStore } from "../../src/llm/capabilities.ts";
import { kindForStatus, LLMError } from "../../src/llm/errors.ts";
import { Semaphore } from "../../src/llm/limit.ts";
import { backoffDelay } from "../../src/llm/retry.ts";
import { redactSecrets } from "../../src/llm/trace.ts";
import {
  apiError,
  chatText,
  fixture,
  harness,
  responsesText,
  TEST_KEY,
  testConfig,
} from "./helpers.ts";

const user = [{ role: "user" as const, content: "Write one line." }];
const chat = testConfig({ api: "chat" });
const call = { agent: "writer", messages: user };

describe("error kinds", () => {
  it.each([
    [401, "", null, "auth"],
    [403, "", null, "auth"],
    [404, "", null, "not_found"],
    [405, "", null, "unsupported"],
    [408, "", null, "timeout"],
    [400, "Unsupported parameter: 'store'", null, "unsupported"],
    [400, "Invalid value for 'messages'", null, "bad_request"],
    [422, "unknown field", null, "bad_request"],
    [429, "", "rate_limit_exceeded", "rate_limit"],
    [429, "", "insufficient_quota", "quota"],
    [500, "", null, "server"],
    [503, "", null, "server"],
  ])("%i %s → %s", (status, message, code, kind) => {
    expect(kindForStatus(status, message, code)).toBe(kind);
  });

  it("retries only rate limits, server errors, timeouts, network errors and dropped streams", () => {
    const retryable = ["rate_limit", "server", "timeout", "network", "stream_dropped"];
    for (const kind of [
      "auth",
      "quota",
      "bad_request",
      "not_found",
      "unsupported",
      "rate_limit",
      "server",
      "timeout",
      "network",
      "stream_dropped",
    ] as const) {
      expect(new LLMError(kind, "x").retryable).toBe(retryable.includes(kind));
    }
  });
});

describe("retries", () => {
  it("backs off with jitter and honors retry-after", () => {
    const policy = {
      maxRetries: 3,
      baseDelayMs: 1000,
      maxDelayMs: 30_000,
      maxRetryAfterMs: 120_000,
    };
    expect(backoffDelay(0, undefined, policy, () => 0.5)).toBe(500);
    expect(backoffDelay(3, undefined, policy, () => 1)).toBe(8000);
    expect(backoffDelay(10, undefined, policy, () => 1)).toBe(30_000);
    expect(backoffDelay(0, 2500, policy)).toBe(2500);
    expect(backoffDelay(0, 999_999, policy)).toBe(120_000);
  });

  it("retries a 429 and waits as long as the server asks", async () => {
    const h = await harness(
      [
        apiError(429, "Rate limit reached", "rate_limit_exceeded", { "retry-after-ms": "20" }),
        await chatReply(),
      ],
      chat,
    );
    expect((await h.llm.complete(call)).text).toBe("El faro seguía encendido.");
    expect(h.sleeps).toEqual([20]);
  });

  it("does not retry quota errors or other 4xx", async () => {
    const quota = await harness(
      [{ status: 429, json: await fixture("chat/error-quota.json") }],
      chat,
    );
    await expect(quota.llm.complete(call)).rejects.toMatchObject({ kind: "quota" });
    expect(quota.requests).toHaveLength(1);

    const auth = await harness([apiError(401, "Incorrect API key provided")], chat);
    await expect(auth.llm.complete(call)).rejects.toMatchObject({ kind: "auth", status: 401 });
    expect(auth.sleeps).toEqual([]);
  });

  it("gives up after maxRetries", async () => {
    const h = await harness(
      [apiError(500, "boom"), apiError(502, "boom"), apiError(503, "boom")],
      testConfig({ api: "chat", maxRetries: 2 }),
    );
    await expect(h.llm.complete(call)).rejects.toMatchObject({ kind: "server" });
    expect(h.requests).toHaveLength(3);
    expect(h.sleeps).toEqual([500, 1000]);
  });

  it("retries network failures", async () => {
    const h = await harness([{ networkError: true }, await chatReply()], chat);
    expect((await h.llm.complete(call)).text).toBe("El faro seguía encendido.");
    expect(h.tracer.entries[0]?.error?.kind).toBe("network");
  });
});

describe("stream timeouts", () => {
  const fast = testConfig({ api: "chat", timeouts: { firstTokenMs: 40, idleMs: 40 } });

  it("gives up on a stream that never sends text, then retries", async () => {
    const h = await harness(
      [{ hang: true }, { sse: (await fixture("chat/stream-text.json")) as unknown[], api: "chat" }],
      fast,
    );
    const result = await h.llm.complete({ ...call, stream: true });
    expect(result.text).toBe("مرحبا بالعالم");
    expect(h.tracer.entries[0]?.error?.kind).toBe("timeout");
  });

  it("gives up on a stream that goes silent", async () => {
    const dropped = (await fixture("chat/stream-dropped.json")) as unknown[];
    const h = await harness(
      [
        { sse: dropped, api: "chat", hang: true },
        { sse: dropped, api: "chat", hang: true },
      ],
      testConfig({ api: "chat", maxRetries: 1, timeouts: { firstTokenMs: 1000, idleMs: 40 } }),
    );
    await expect(h.llm.complete({ ...call, stream: true })).rejects.toMatchObject({
      kind: "timeout",
    });
    expect(h.requests).toHaveLength(2);
  });
});

describe("api: auto", () => {
  it("falls back to Chat when /responses is missing, and remembers it", async () => {
    const store = createMemoryCapabilityStore();
    const h = await harness(
      [apiError(404, "Not Found"), await chatReply(), await chatReply()],
      testConfig({ api: "auto" }),
      store,
    );
    expect((await h.llm.complete(call)).api).toBe("chat");
    expect(store.get(h.clientFor("test", "test-model").cacheKey("auto"))?.api).toBe("chat");

    await h.llm.complete(call);
    expect(h.requests.map((request) => new URL(request.url).pathname)).toEqual([
      "/v1/responses",
      "/v1/chat/completions",
      "/v1/chat/completions",
    ]);
  });

  it("keeps Responses when it works", async () => {
    const store = createMemoryCapabilityStore();
    const h = await harness([responsesText("ok")], testConfig({ api: "auto" }), store);
    expect((await h.llm.complete(call)).api).toBe("responses");
    expect(store.get(h.clientFor("test", "test-model").cacheKey("auto"))?.api).toBe("responses");
  });

  it("does not hide real errors behind the fallback", async () => {
    const h = await harness([apiError(401, "bad key")], testConfig({ api: "auto" }));
    await expect(h.llm.complete(call)).rejects.toMatchObject({ kind: "auth" });
    expect(h.requests).toHaveLength(1);
  });
});

describe("cut-off answers", () => {
  it("asks the model to continue and joins the parts", async () => {
    const h = await harness(
      [{ json: await fixture("chat/length.json") }, chatText(" reached the oasis.")],
      chat,
    );
    const result = await h.llm.complete(call);

    expect(result).toMatchObject({
      text: "The caravan crossed the dunes and reached the oasis.",
      finishReason: "stop",
      usage: { input: 51, output: 17 },
    });
    const messages = h.requests[1]?.body.messages as { role: string; content: string }[];
    expect(messages.at(-2)).toEqual({
      role: "assistant",
      content: "The caravan crossed the dunes and",
    });
    expect(messages.at(-1)?.role).toBe("user");
    expect(messages.at(-1)?.content).toContain("Continue exactly where it stopped");
    expect(h.tracer.entries[1]?.purpose).toBe("continue");
  });

  it("stops after two continuations and still reports length", async () => {
    const h = await harness(
      [chatText("a", "length"), chatText("b", "length"), chatText("c", "length")],
      chat,
    );
    const result = await h.llm.complete(call);
    expect(result).toMatchObject({ text: "abc", finishReason: "length" });
    expect(h.requests).toHaveLength(3);
  });
});

describe("tracing and secrets", () => {
  it("records every attempt with params, usage and latency, and never the key", async () => {
    const h = await harness(
      [apiError(500, `server echoed ${TEST_KEY}`), await chatReply()],
      testConfig({ api: "chat", extraBody: { api_key: TEST_KEY, top_p: 0.9 } }),
    );
    await h.llm.complete({ ...call, temperature: 0.4 });

    expect(h.tracer.entries).toHaveLength(2);
    expect(h.tracer.entries[1]).toMatchObject({
      agent: "writer",
      purpose: "complete",
      provider: "test",
      model: "test-model",
      api: "chat",
      stream: false,
      attempt: 1,
      finishReason: "stop",
      usage: { input: 40, output: 8 },
      params: { temperature: 0.4, top_p: 0.9, api_key: "[REDACTED]" },
    });
    expect(h.tracer.entries[0]?.error?.message).toContain("[REDACTED]");
    expect(JSON.stringify(h.tracer.entries)).not.toContain(TEST_KEY);
  });

  it("redacts secret-looking keys and known secret values anywhere", () => {
    const value = {
      headers: { Authorization: "Bearer x" },
      nested: [`key=${TEST_KEY}`],
      max_output_tokens: 5,
    };
    expect(redactSecrets(value, [TEST_KEY])).toEqual({
      headers: { Authorization: "[REDACTED]" },
      nested: ["key=[REDACTED]"],
      max_output_tokens: 5,
    });
  });

  it("warns once about reserved extraBody keys", async () => {
    const h = await harness(
      [await chatReply(), await chatReply()],
      testConfig({ api: "chat", extraBody: { model: "x" } }),
    );
    await h.llm.complete(call);
    await h.llm.complete(call);
    expect(h.warnings).toEqual([
      { key: "llm.warn.reservedExtraBodyKey", vars: { provider: "test", key: "model" } },
    ]);
    expect(h.requests[0]?.body.model).toBe("test-model");
  });

  it("fails before any request when the key variable is not set", async () => {
    const h = await harness([], testConfig({ apiKeyEnv: "NOT_SET_ANYWHERE" }));
    await expect(h.llm.complete(call)).rejects.toMatchObject({
      kind: "missing_key",
      message: "NOT_SET_ANYWHERE",
    });
    expect(h.requests).toEqual([]);
  });
});

describe("Semaphore", () => {
  it("never runs more than its size at once", async () => {
    const semaphore = new Semaphore(2);
    let running = 0;
    let peak = 0;
    const task = () =>
      semaphore.run(async () => {
        running++;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running--;
      });
    await Promise.all([task(), task(), task(), task(), task()]);
    expect(peak).toBe(2);
    expect(semaphore.active).toBe(0);
  });
});

async function chatReply() {
  return { json: await fixture("chat/text.json") };
}
