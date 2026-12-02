import { describe, expect, it } from "vitest";
import { z } from "zod";
import { FakeLLM } from "../../src/llm/fake.ts";
import { resolveRoute } from "../../src/llm/service.ts";
import { StructuredOutputError } from "../../src/llm/structured.ts";
import { harness, responsesText, testConfig } from "./helpers.ts";

const user = [{ role: "user" as const, content: "Go." }];

describe("FakeLLM", () => {
  it("replies in order, per agent, and records every call", async () => {
    const llm = new FakeLLM({
      planner: ["intent 1", "intent 2"],
      writer: [{ text: "Chapter one.", usage: { input: 1, output: 2 } }],
    });

    expect((await llm.complete({ agent: "planner", messages: user })).text).toBe("intent 1");
    expect(await llm.complete({ agent: "writer", messages: user })).toMatchObject({
      text: "Chapter one.",
      usage: { input: 1, output: 2 },
      finishReason: "stop",
    });
    expect((await llm.complete({ agent: "planner", messages: user })).text).toBe("intent 2");
    expect(llm.calls.map((call) => call.agent)).toEqual(["planner", "writer", "planner"]);
    expect(llm.remaining()).toBe(0);
  });

  it("fails loudly when the script runs out", async () => {
    const llm = new FakeLLM();
    await expect(llm.complete({ agent: "auditor", messages: user })).rejects.toThrow(
      'no scripted reply left for agent "auditor"',
    );
  });

  it("supports functions, errors, JSON replies and streaming callbacks", async () => {
    const llm = new FakeLLM()
      .add("echo", (call) => `you said ${call.messages[0]?.content ?? ""}`)
      .add("broken", new Error("boom"))
      .add("observer", { json: { add: [] } }, "not json");
    const deltas: string[] = [];

    expect(
      (
        await llm.complete({
          agent: "echo",
          messages: user,
          stream: true,
          onDelta: (d) => deltas.push(d),
        })
      ).text,
    ).toBe("you said Go.");
    expect(deltas).toEqual(["you said Go."]);
    await expect(llm.complete({ agent: "broken", messages: user })).rejects.toThrow("boom");

    const schema = z.strictObject({ add: z.array(z.string()) });
    expect((await llm.completeJson({ agent: "observer", messages: user }, schema)).value).toEqual({
      add: [],
    });
    await expect(
      llm.completeJson({ agent: "observer", messages: user }, schema),
    ).rejects.toBeInstanceOf(StructuredOutputError);
  });
});

describe("routing", () => {
  const config = testConfig(
    {},
    {
      defaultModel: { temperature: 0.5, maxOutputTokens: 1000 },
      routes: {
        writer: { model: "creative-model", temperature: 0.9 },
        auditor: { temperature: 0 },
      },
    },
  );

  it("fills unset route fields from models.default", () => {
    expect(resolveRoute(config, "writer")).toMatchObject({
      providerName: "test",
      model: "creative-model",
      route: { temperature: 0.9 },
    });
    expect(resolveRoute(config, "auditor")).toMatchObject({
      model: "test-model",
      route: { temperature: 0 },
    });
    expect(resolveRoute(config, "planner")).toMatchObject({
      model: "test-model",
      route: {},
      fallback: { temperature: 0.5, maxOutputTokens: 1000 },
    });
  });

  it("lets the route beat the agent, and the agent beat models.default", async () => {
    const h = await harness([responsesText("a"), responsesText("b"), responsesText("c")], config);
    await h.llm.complete({ agent: "writer", messages: user, temperature: 0.2 });
    await h.llm.complete({ agent: "planner", messages: user, temperature: 0.2 });
    await h.llm.complete({ agent: "critic", route: "auditor", messages: user });

    expect(
      h.requests.map((request) => [
        request.body.model,
        request.body.temperature,
        request.body.max_output_tokens,
      ]),
    ).toEqual([
      ["creative-model", 0.9, 1000],
      ["test-model", 0.2, 1000],
      ["test-model", 0, 1000],
    ]);
    expect(h.tracer.entries.map((entry) => entry.agent)).toEqual(["writer", "planner", "critic"]);
  });
});
