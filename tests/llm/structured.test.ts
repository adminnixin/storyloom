import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  extractJson,
  StructuredOutputError,
  strictProblems,
  toJsonSchema,
} from "../../src/llm/structured.ts";
import { apiError, chatText, harness, responsesText, testConfig } from "./helpers.ts";

const character = z.strictObject({
  name: z.string(),
  age: z.number(),
  alias: z.string().nullable(),
});
const call = {
  agent: "architect",
  messages: [{ role: "user" as const, content: "Invent a character." }],
};
const good = '{"name":"Ada","age":30,"alias":null}';

describe("extractJson", () => {
  it.each([
    [good, { name: "Ada", age: 30, alias: null }],
    ['Sure! Here it is:\n```json\n{"a": [1, 2]}\n```', { a: [1, 2] }],
    [
      'Use {braces} carefully. {"text": "a } inside a string", "n": 1} done',
      { text: "a } inside a string", n: 1 },
    ],
    ["[1, 2, 3]", [1, 2, 3]],
    ['{"quote": "she said \\"hi\\""}', { quote: 'she said "hi"' }],
  ])("finds JSON in %j", (text, value) => {
    expect(extractJson(text)).toEqual({ found: true, value });
  });

  it("reports when there is no JSON", () => {
    expect(extractJson("No JSON here {not: valid")).toEqual({ found: false });
  });
});

describe("JSON schemas", () => {
  it("converts zod to a strict-compatible JSON schema without $schema", () => {
    const schema = toJsonSchema(character);
    expect(schema).not.toHaveProperty("$schema");
    expect(schema).toMatchObject({
      type: "object",
      additionalProperties: false,
      required: ["name", "age", "alias"],
    });
    expect(strictProblems(schema)).toEqual([]);
  });

  it("lists what breaks strict mode", () => {
    const loose = toJsonSchema(z.object({ name: z.string(), nick: z.string().optional() }));
    expect(strictProblems(loose)).toEqual(
      expect.arrayContaining(["$.nick: must be required (use nullable)"]),
    );
  });
});

describe("the structured-output ladder", () => {
  it("1. uses native strict JSON schema when it validates", async () => {
    const h = await harness([responsesText(good)]);
    const result = await h.llm.completeJson(call, character);

    expect(result).toMatchObject({ value: { name: "Ada", age: 30, alias: null }, rung: "native" });
    expect(h.requests[0]?.body.text).toMatchObject({
      format: { type: "json_schema", name: "architect_output", strict: true },
    });
    expect(h.tracer.entries[0]?.purpose).toBe("json:native");
  });

  it("2. falls back to JSON mode with the schema in the prompt when native is refused", async () => {
    const h = await harness([
      apiError(
        400,
        "Invalid parameter: 'text.format' of type 'json_schema' is not supported with this model.",
      ),
      responsesText(good),
    ]);
    const result = await h.llm.completeJson(
      { ...call, system: "You are the Architect." },
      character,
    );

    expect(result.rung).toBe("jsonObject");
    const second = h.requests[1]?.body;
    expect(second?.text).toEqual({ format: { type: "json_object" } });
    expect(second?.instructions).toMatch(/^You are the Architect\.\n\nReply with one JSON value/u);
    expect(second?.instructions).toContain('"additionalProperties": false');
  });

  it("3. tries a plain prompt and pulls the JSON out of prose", async () => {
    const h = await harness([
      responsesText("not json"),
      responsesText("{broken"),
      responsesText(`Here you go: ${good} Enjoy!`),
    ]);
    const result = await h.llm.completeJson(call, character);
    expect(result.rung).toBe("prompt");
    expect(h.requests[2]?.body).not.toHaveProperty("text");
  });

  it("4. makes one repair call that shows the validation errors", async () => {
    const wrong = '{"name":"Ada","age":"thirty","alias":null}';
    const h = await harness([
      responsesText(wrong),
      responsesText(wrong),
      responsesText(wrong),
      responsesText(good),
    ]);
    const result = await h.llm.completeJson(call, character);

    expect(result.rung).toBe("repair");
    expect(result.attempts.map((attempt) => attempt.rung)).toEqual([
      "native",
      "jsonObject",
      "prompt",
    ]);
    const input = h.requests[3]?.body.input as { role: string; content: string }[];
    expect(input.at(-2)).toEqual({ role: "assistant", content: wrong });
    expect(input.at(-1)?.content).toContain("These problems were found");
    expect(input.at(-1)?.content).toContain("age");
  });

  it("5. fails loudly with every reply attached", async () => {
    const h = await harness([
      responsesText("a"),
      responsesText("b"),
      responsesText("c"),
      responsesText("d"),
    ]);
    const error = await h.llm.completeJson(call, character).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(StructuredOutputError);
    expect(
      (error as StructuredOutputError).attempts.map((attempt) => [attempt.rung, attempt.text]),
    ).toEqual([
      ["native", "a"],
      ["jsonObject", "b"],
      ["prompt", "c"],
      ["repair", "d"],
    ]);
  });

  it("skips rungs the provider cannot do", async () => {
    const h = await harness(
      [chatText(good)],
      testConfig({ api: "chat", capabilities: { jsonSchema: false } }),
    );
    const result = await h.llm.completeJson(call, character);
    expect(result.rung).toBe("jsonObject");
    expect(h.requests[0]?.body.response_format).toEqual({ type: "json_object" });
  });

  it("does not hide errors that are not about the format", async () => {
    const h = await harness([apiError(401, "Incorrect API key")]);
    await expect(h.llm.completeJson(call, character)).rejects.toMatchObject({ kind: "auth" });
    expect(h.requests).toHaveLength(1);
  });

  it("runs the ladder for complete() with a raw JSON schema", async () => {
    const h = await harness([responsesText('{"ok": true}')]);
    const schema = {
      type: "object",
      properties: { ok: { type: "boolean" } },
      required: ["ok"],
      additionalProperties: false,
    };
    const result = await h.llm.complete({ ...call, json: { name: "flag", schema } });
    expect(result.text).toBe('{"ok": true}');
    expect(h.requests[0]?.body.text).toMatchObject({ format: { name: "flag", strict: true } });
  });
});
