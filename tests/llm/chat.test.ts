import { describe, expect, it } from "vitest";
import { defaultCapabilities } from "../../src/llm/capabilities.ts";
import { buildChatBody, parseChatChunk, parseChatResult } from "../../src/llm/chat.ts";
import type { WireRequest } from "../../src/llm/types.ts";
import { fixture, harness, testConfig } from "./helpers.ts";

const request: WireRequest = {
  model: "test-model",
  system: "You are the Writer.",
  messages: [
    { role: "user", content: "Write one line." },
    { role: "assistant", content: "Done." },
    { role: "user", content: "Again." },
  ],
  maxOutputTokens: 300,
  temperature: 0.7,
  reasoningEffort: "medium",
  format: { type: "text" },
  store: false,
};
const caps = defaultCapabilities("chat");
const chatConfig = testConfig({ api: "chat" });
const user = [{ role: "user" as const, content: "Write one line." }];

describe("Chat Completions: request mapping", () => {
  it("maps the system prompt to the first message and keeps the rest in order", () => {
    const { body } = buildChatBody(request, caps, {}, false);
    expect(body).toEqual({
      model: "test-model",
      messages: [
        { role: "system", content: "You are the Writer." },
        { role: "user", content: "Write one line." },
        { role: "assistant", content: "Done." },
        { role: "user", content: "Again." },
      ],
      max_completion_tokens: 300,
      temperature: 0.7,
      reasoning_effort: "medium",
    });
    expect(body).not.toHaveProperty("store");
    expect(body).not.toHaveProperty("n");
  });

  it("follows the provider's capabilities", () => {
    const { body } = buildChatBody(
      request,
      {
        ...caps,
        systemRole: "developer",
        maxTokensParam: "max_tokens",
        temperature: false,
        reasoningEffort: false,
        store: true,
      },
      {},
      false,
    );
    expect((body.messages as { role: string }[])[0]?.role).toBe("developer");
    expect(body).toMatchObject({ max_tokens: 300, store: false });
    expect(body).not.toHaveProperty("max_completion_tokens");
    expect(body).not.toHaveProperty("temperature");
    expect(body).not.toHaveProperty("reasoning_effort");
  });

  it("maps both JSON formats and stream options", () => {
    const schema = { type: "object", properties: {}, required: [], additionalProperties: false };
    const native = buildChatBody(
      { ...request, format: { type: "json_schema", name: "delta", schema, strict: true } },
      caps,
      {},
      false,
    );
    expect(native.body.response_format).toEqual({
      type: "json_schema",
      json_schema: { name: "delta", strict: true, schema },
    });
    const object = buildChatBody({ ...request, format: { type: "json_object" } }, caps, {}, true);
    expect(object.body).toMatchObject({
      response_format: { type: "json_object" },
      stream: true,
      stream_options: { include_usage: true },
    });
    const noUsage = buildChatBody(request, { ...caps, streamUsage: false }, {}, true);
    expect(noUsage.body).not.toHaveProperty("stream_options");
  });
});

describe("Chat Completions: response parsing", () => {
  it("reads text, finish reason and usage", async () => {
    expect(parseChatResult(await fixture("chat/text.json"))).toEqual({
      text: "El faro seguía encendido.",
      finishReason: "stop",
      usage: { input: 40, output: 8 },
    });
    expect(parseChatResult(await fixture("chat/length.json")).finishReason).toBe("length");
  });

  it("drops <think> blocks and ignores reasoning_content", async () => {
    expect(parseChatResult(await fixture("chat/think.json")).text).toBe("她慢慢地关上了门。");
  });

  it("accepts content given as an array of parts", () => {
    const raw = {
      choices: [
        {
          message: {
            content: [
              { type: "text", text: "Hola " },
              { type: "text", text: "mundo" },
            ],
          },
          finish_reason: "stop",
        },
      ],
    };
    expect(parseChatResult(raw).text).toBe("Hola mundo");
  });

  it("maps refusals and rejects replies without choices", () => {
    const refusal = {
      choices: [{ message: { content: null, refusal: "No." }, finish_reason: "stop" }],
    };
    expect(parseChatResult(refusal).finishReason).toBe("filtered");
    expect(() => parseChatResult({ choices: [] })).toThrow(
      expect.objectContaining({ kind: "invalid_response" }),
    );
  });

  it("reads text, finish reason and usage from stream chunks", async () => {
    const chunks = (await fixture("chat/stream-text.json")) as unknown[];
    const updates = chunks.flatMap((chunk) => parseChatChunk(chunk));
    expect(
      updates.filter((u) => u.kind === "delta").map((u) => (u.kind === "delta" ? u.text : "")),
    ).toEqual(["<thi", "nk>plan</think>\n", "مرحبا ", "بالعالم"]);
    expect(updates).toContainEqual({ kind: "finish", finishReason: "stop" });
    expect(updates).toContainEqual({ kind: "usage", usage: { input: 9, output: 6 } });
  });
});

describe("Chat Completions: through the openai SDK", () => {
  it("posts to /chat/completions", async () => {
    const h = await harness([{ json: await fixture("chat/text.json") }], chatConfig);
    const result = await h.llm.complete({ agent: "writer", messages: user });
    expect(result).toMatchObject({ text: "El faro seguía encendido.", api: "chat" });
    expect(h.requests[0]?.url).toBe("https://llm.test/v1/chat/completions");
    expect(h.requests[0]?.body).not.toHaveProperty("store");
  });

  it("streams without showing reasoning, even when a tag is split across chunks", async () => {
    const h = await harness(
      [{ sse: (await fixture("chat/stream-text.json")) as unknown[], api: "chat" }],
      chatConfig,
    );
    const deltas: string[] = [];
    const result = await h.llm.complete({
      agent: "writer",
      messages: user,
      stream: true,
      onDelta: (text) => deltas.push(text),
    });
    expect(deltas.join("")).toBe("مرحبا بالعالم");
    expect(result).toMatchObject({
      text: "مرحبا بالعالم",
      finishReason: "stop",
      usage: { input: 9, output: 6 },
    });
    expect(h.requests[0]?.body).toMatchObject({
      stream: true,
      stream_options: { include_usage: true },
    });
  });

  it("retries a stream that ends without a finish reason", async () => {
    const h = await harness(
      [
        { sse: (await fixture("chat/stream-dropped.json")) as unknown[], api: "chat", done: false },
        { sse: (await fixture("chat/stream-text.json")) as unknown[], api: "chat" },
      ],
      chatConfig,
    );
    const result = await h.llm.complete({ agent: "writer", messages: user, stream: true });
    expect(result.text).toBe("مرحبا بالعالم");
    expect(h.tracer.entries[0]?.error?.kind).toBe("stream_dropped");
  });

  it("asks once more without streaming when a stream has usage but no text", async () => {
    const h = await harness(
      [
        { sse: (await fixture("chat/stream-usage-only.json")) as unknown[], api: "chat" },
        { json: await fixture("chat/text.json") },
      ],
      chatConfig,
    );
    const result = await h.llm.complete({ agent: "writer", messages: user, stream: true });
    expect(result.text).toBe("El faro seguía encendido.");
    expect(result.usage).toEqual({ input: 49, output: 33 });
    expect(h.requests[1]?.body).not.toHaveProperty("stream");
  });
});
