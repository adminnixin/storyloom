import { describe, expect, it } from "vitest";
import { defaultCapabilities } from "../../src/llm/capabilities.ts";
import { buildChatBody, parseChatResult } from "../../src/llm/chat.ts";
import { FakeLLM } from "../../src/llm/fake.ts";
import { buildResponsesBody, parseResponsesResult } from "../../src/llm/responses.ts";
import type { ToolSpec, Turn, WireRequest } from "../../src/llm/types.ts";
import {
  chatText,
  chatToolCall,
  fixture,
  harness,
  responsesText,
  responsesToolCall,
  testConfig,
} from "./helpers.ts";

const tool: ToolSpec = {
  name: "list_threads",
  description: "Lists the plot threads.",
  parameters: {
    type: "object",
    properties: { open: { type: "boolean" } },
    required: ["open"],
    additionalProperties: false,
  },
  strict: true,
};

const turns: Turn[] = [
  {
    type: "assistant",
    content: "Let me look.",
    toolCalls: [{ id: "call_1", name: "list_threads", arguments: '{"open":true}' }],
  },
  { type: "tool_result", callId: "call_1", name: "list_threads", output: "letter: open" },
];

const request: WireRequest = {
  model: "test-model",
  system: "You are the assistant.",
  messages: [{ role: "user", content: "Which threads are open?" }],
  format: { type: "text" },
  store: false,
  tools: [tool],
  turns,
};

describe("tool calling: Chat Completions mapping", () => {
  it("sends nested function tools, tool_calls on the assistant and role tool results", () => {
    const { body } = buildChatBody(request, defaultCapabilities("chat"), {}, false);
    expect(body.tools).toEqual([
      {
        type: "function",
        function: {
          name: "list_threads",
          description: "Lists the plot threads.",
          parameters: tool.parameters,
          strict: true,
        },
      },
    ]);
    expect(body.messages).toEqual([
      { role: "system", content: "You are the assistant." },
      { role: "user", content: "Which threads are open?" },
      {
        role: "assistant",
        content: "Let me look.",
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "list_threads", arguments: '{"open":true}' },
          },
        ],
      },
      { role: "tool", tool_call_id: "call_1", content: "letter: open" },
    ]);
  });

  it("reads every tool call from a reply", async () => {
    const parsed = parseChatResult(await fixture("chat/tool-call.json"));
    expect(parsed.text).toBe("Let me look at the open threads.");
    expect(parsed.finishReason).toBe("stop");
    expect(parsed.toolCalls).toEqual([
      { id: "call_12345xyz", name: "list_threads", arguments: '{"open":true}' },
      { id: "call_67890abc", name: "read_chapter", arguments: '{"chapter":5}' },
    ]);
  });

  it("refuses tools when the provider's tools capability is off", () => {
    const off = { ...defaultCapabilities("chat"), tools: false };
    expect(() => buildChatBody(request, off, {}, false)).toThrow(/tool calling is turned off/u);
  });
});

describe("tool calling: Responses API mapping", () => {
  it("sends flat function tools, function_call items and function_call_output", () => {
    const { body } = buildResponsesBody(request, defaultCapabilities("responses"), {}, false);
    expect(body.tools).toEqual([
      {
        type: "function",
        name: "list_threads",
        description: "Lists the plot threads.",
        parameters: tool.parameters,
        strict: true,
      },
    ]);
    expect(body.input).toEqual([
      { role: "user", content: "Which threads are open?" },
      { role: "assistant", content: "Let me look." },
      {
        type: "function_call",
        call_id: "call_1",
        name: "list_threads",
        arguments: '{"open":true}',
      },
      { type: "function_call_output", call_id: "call_1", output: "letter: open" },
    ]);
    // store: false, so reasoning must come back in a form that can be sent again.
    expect(body.include).toEqual(["reasoning.encrypted_content"]);
    expect(body.store).toBe(false);
  });

  it("reads function calls and keeps the output items, reasoning included, to send back", async () => {
    const raw = (await fixture("responses/tool-call.json")) as { output: unknown[] };
    const parsed = parseResponsesResult(raw);
    expect(parsed.text).toBe("Let me look at the open threads.");
    expect(parsed.toolCalls?.map((call) => [call.id, call.name, call.arguments])).toEqual([
      ["call_12345xyz", "list_threads", '{"open":true}'],
      ["call_67890abc", "read_chapter", '{"chapter":5}'],
    ]);
    expect(parsed.native).toEqual({ api: "responses", items: raw.output });

    const again = buildResponsesBody(
      {
        ...request,
        turns: [
          {
            type: "assistant",
            content: parsed.text,
            toolCalls: parsed.toolCalls ?? [],
            native: parsed.native!,
          },
        ],
      },
      defaultCapabilities("responses"),
      {},
      false,
    );
    expect((again.body.input as unknown[]).slice(1)).toEqual(raw.output);
  });

  it("does not ask for reasoning content from a server without reasoning", () => {
    const caps = { ...defaultCapabilities("responses"), reasoningEffort: false };
    const { body } = buildResponsesBody(request, caps, {}, false);
    expect(body).not.toHaveProperty("include");
  });
});

describe("tool calling: through the model client", () => {
  it.each(["responses", "chat"] as const)(
    "returns the turn to append, then sends it back with the result (%s)",
    async (api) => {
      const h = await harness(
        api === "responses"
          ? [responsesToolCall("list_threads", { open: true }, "call_9"), responsesText("One.")]
          : [chatToolCall("list_threads", { open: true }, "call_9"), chatText("One.")],
        testConfig({ api }),
      );
      const call = {
        agent: "ask",
        messages: [{ role: "user" as const, content: "Open threads?" }],
        tools: [tool],
        stream: true,
      };
      const first = await h.llm.complete(call);
      expect(first.toolCalls).toEqual([
        { id: "call_9", name: "list_threads", arguments: '{"open":true}' },
      ]);
      expect(first.turn?.toolCalls).toHaveLength(1);
      // Tool turns are never streamed.
      expect(h.requests[0]?.body.stream).toBeUndefined();

      const second = await h.llm.complete({
        ...call,
        turns: [
          first.turn!,
          { type: "tool_result", callId: "call_9", name: "list_threads", output: "letter" },
        ],
      });
      expect(second.text).toBe("One.");
      const sent = JSON.stringify(h.requests[1]?.body);
      expect(sent).toContain(
        api === "responses" ? "function_call_output" : '"tool_call_id":"call_9"',
      );
    },
  );
});

describe("FakeLLM tool calls", () => {
  it("scripts tool calls and returns the turn", async () => {
    const llm = new FakeLLM({
      ask: [{ toolCalls: [{ name: "list_threads", arguments: { open: true } }] }],
    });
    const result = await llm.complete({ agent: "ask", messages: [], tools: [tool] });
    expect(result.toolCalls).toEqual([
      { id: "call_1_1", name: "list_threads", arguments: '{"open":true}' },
    ]);
    expect(result.turn).toEqual({ type: "assistant", content: "", toolCalls: result.toolCalls });
  });
});
