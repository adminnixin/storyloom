import { describe, expect, it } from "vitest";
import { defaultCapabilities } from "../../src/llm/capabilities.ts";
import { LLMError } from "../../src/llm/errors.ts";
import { buildResponsesBody, parseResponsesResult } from "../../src/llm/responses.ts";
import type { WireRequest } from "../../src/llm/types.ts";
import { fixture, harness, TEST_KEY } from "./helpers.ts";

const request: WireRequest = {
  model: "test-model",
  system: "You are the Writer.",
  messages: [{ role: "user", content: "Write one line." }],
  maxOutputTokens: 500,
  temperature: 0.9,
  reasoningEffort: "low",
  format: { type: "text" },
  store: false,
};
const caps = defaultCapabilities("responses");
const user = [{ role: "user" as const, content: "Write one line." }];

describe("Responses API: request mapping", () => {
  it("maps every field of the internal request", () => {
    const { body, ignoredKeys } = buildResponsesBody(request, caps, {}, false);
    expect(body).toEqual({
      model: "test-model",
      instructions: "You are the Writer.",
      input: [{ role: "user", content: "Write one line." }],
      max_output_tokens: 500,
      temperature: 0.9,
      reasoning: { effort: "low" },
      store: false,
    });
    expect(ignoredKeys).toEqual([]);
    expect(body).not.toHaveProperty("n");
  });

  it("sends a parameter only when its capability is on", () => {
    const off = { ...caps, temperature: false, reasoningEffort: false, store: false };
    const { body } = buildResponsesBody(request, off, {}, false);
    expect(body).not.toHaveProperty("temperature");
    expect(body).not.toHaveProperty("reasoning");
    expect(body).not.toHaveProperty("store");
  });

  it("maps both JSON formats", () => {
    const schema = { type: "object", properties: {}, required: [], additionalProperties: false };
    const native = buildResponsesBody(
      { ...request, format: { type: "json_schema", name: "intent", schema, strict: true } },
      caps,
      {},
      false,
    );
    expect(native.body.text).toEqual({
      format: { type: "json_schema", name: "intent", strict: true, schema },
    });
    const object = buildResponsesBody(
      { ...request, format: { type: "json_object" } },
      caps,
      {},
      true,
    );
    expect(object.body.text).toEqual({ format: { type: "json_object" } });
    expect(object.body.stream).toBe(true);
  });

  it("merges extraBody but never its reserved keys", () => {
    const { body, ignoredKeys } = buildResponsesBody(
      request,
      caps,
      { top_p: 0.5, service_tier: "flex", model: "other", input: [], stream: true },
      false,
    );
    expect(body).toMatchObject({ top_p: 0.5, service_tier: "flex", model: "test-model" });
    expect(body).not.toHaveProperty("stream");
    expect(ignoredKeys).toEqual(["model", "input", "stream"]);
  });
});

describe("Responses API: response parsing", () => {
  it("reads text and usage and ignores reasoning items", async () => {
    expect(parseResponsesResult(await fixture("responses/text.json"))).toEqual({
      text: "The lighthouse keeper waved.",
      finishReason: "stop",
      usage: { input: 42, output: 7 },
    });
  });

  it("keeps only the final answer when the model also wrote commentary", async () => {
    expect(parseResponsesResult(await fixture("responses/commentary.json")).text).toBe(
      "雨が降っていた。",
    );
  });

  it("maps incomplete and refusal replies", async () => {
    expect(parseResponsesResult(await fixture("responses/incomplete.json")).finishReason).toBe(
      "length",
    );
    expect(parseResponsesResult(await fixture("responses/refusal.json"))).toMatchObject({
      text: "",
      finishReason: "filtered",
    });
  });

  it("turns failed responses and garbage into LLM errors", () => {
    const failed = {
      status: "failed",
      output: [],
      error: { code: "server_error", message: "boom" },
    };
    expect(() => parseResponsesResult(failed)).toThrow(LLMError);
    expect(() => parseResponsesResult("not an object")).toThrow(
      expect.objectContaining({ kind: "invalid_response" }),
    );
  });
});

describe("Responses API: through the openai SDK", () => {
  it("posts to /responses with store: false and the key only in the header", async () => {
    const h = await harness([{ json: await fixture("responses/text.json") }]);
    const result = await h.llm.complete({ agent: "writer", system: "S", messages: user });

    expect(result).toMatchObject({
      text: "The lighthouse keeper waved.",
      finishReason: "stop",
      api: "responses",
      provider: "test",
      model: "test-model",
      usage: { input: 42, output: 7 },
    });
    const [sent] = h.requests;
    expect(sent?.url).toBe("https://llm.test/v1/responses");
    expect(sent?.method).toBe("POST");
    expect(sent?.headers.get("authorization")).toBe(`Bearer ${TEST_KEY}`);
    expect(sent?.headers.get("openai-organization")).toBeNull();
    expect(sent?.body).toMatchObject({ model: "test-model", instructions: "S", store: false });
    expect(JSON.stringify(sent?.body)).not.toContain(TEST_KEY);
  });

  it("streams visible text only and reads usage from response.completed", async () => {
    const h = await harness([
      { sse: (await fixture("responses/stream-text.json")) as unknown[], api: "responses" },
    ]);
    const deltas: string[] = [];
    const result = await h.llm.complete({
      agent: "writer",
      messages: user,
      stream: true,
      onDelta: (text) => deltas.push(text),
    });

    expect(deltas.join("")).toBe("Mira opened the door.");
    expect(result).toMatchObject({
      text: "Mira opened the door.",
      finishReason: "stop",
      usage: { input: 30, output: 9 },
    });
    expect(h.requests[0]?.body.stream).toBe(true);
  });

  it("retries after an error event in the middle of a stream", async () => {
    const h = await harness([
      { sse: (await fixture("responses/stream-error.json")) as unknown[], api: "responses" },
      { sse: (await fixture("responses/stream-text.json")) as unknown[], api: "responses" },
    ]);
    const result = await h.llm.complete({ agent: "writer", messages: user, stream: true });

    expect(result.text).toBe("Mira opened the door.");
    expect(h.sleeps).toHaveLength(1);
    expect(h.tracer.entries.map((entry) => entry.error?.kind ?? "ok")).toEqual(["server", "ok"]);
  });

  it("reports a refused parameter as bad_request without retrying", async () => {
    const h = await harness([
      { status: 400, json: await fixture("responses/error-unsupported-param.json") },
    ]);
    await expect(h.llm.complete({ agent: "writer", messages: user })).rejects.toMatchObject({
      kind: "unsupported",
      status: 400,
    });
    expect(h.requests).toHaveLength(1);
  });
});
