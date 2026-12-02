import { z } from "zod";
import type { LLMCall, LLMService, StructuredResult } from "./service.ts";
import { checkJson, StructuredOutputError, zodValidator } from "./structured.ts";
import type { ApiKind, FinishReason, LLMResult, ToolCall, Usage } from "./types.ts";

export interface FakeReplyObject {
  text?: string;
  /** Replied as JSON text; handy for completeJson. */
  json?: unknown;
  finishReason?: FinishReason;
  usage?: Usage;
  /** Tools the model "calls"; arguments may be an object (sent as JSON text) or raw text. */
  toolCalls?: { name: string; arguments?: unknown; id?: string }[];
}

/** The JSON form of a script: `{ "<agent id>": [ "text" | { "json": … } | { "text": … } ] }`. */
export const fakeScriptSchema = z.record(
  z.string(),
  z.array(
    z.union([
      z.string(),
      z.strictObject({
        text: z.string().optional(),
        json: z.unknown().optional(),
        finishReason: z.enum(["stop", "length", "filtered", "error"]).optional(),
        usage: z.strictObject({ input: z.int(), output: z.int() }).optional(),
        toolCalls: z
          .array(
            z.strictObject({
              name: z.string(),
              arguments: z.unknown().optional(),
              id: z.string().optional(),
            }),
          )
          .optional(),
      }),
    ]),
  ),
);

/** A FakeLLM from a parsed script file (used by STORYLOOM_FAKE_LLM for demos and tests). */
export function fakeFromScript(data: unknown): FakeLLM {
  const script = fakeScriptSchema.parse(data);
  return new FakeLLM(script);
}

/** A scripted reply: text, a reply object, an error to throw, or a function of the call. */
export type FakeReply =
  string | FakeReplyObject | Error | ((call: LLMCall) => string | FakeReplyObject);

/**
 * An LLMService with scripted replies, keyed by agent id. Each call takes the next reply for
 * its agent and fails loudly when none is left. Every call is kept in `calls`.
 */
export class FakeLLM implements LLMService {
  readonly calls: LLMCall[] = [];
  readonly #replies = new Map<string, FakeReply[]>();
  readonly #api: ApiKind;

  constructor(
    script: Readonly<Record<string, readonly FakeReply[]>> = {},
    api: ApiKind = "responses",
  ) {
    for (const [agent, replies] of Object.entries(script)) this.#replies.set(agent, [...replies]);
    this.#api = api;
  }

  /** Adds replies for an agent, after any already scripted. */
  add(agent: string, ...replies: FakeReply[]): this {
    this.#replies.set(agent, [...(this.#replies.get(agent) ?? []), ...replies]);
    return this;
  }

  /** Replies not used yet, for one agent or for all. */
  remaining(agent?: string): number {
    if (agent !== undefined) return this.#replies.get(agent)?.length ?? 0;
    let total = 0;
    for (const replies of this.#replies.values()) total += replies.length;
    return total;
  }

  complete(call: LLMCall): Promise<LLMResult> {
    this.calls.push(call);
    const reply = this.#replies.get(call.agent)?.shift();
    if (reply === undefined)
      return Promise.reject(new Error(`FakeLLM: no scripted reply left for agent "${call.agent}"`));
    if (reply instanceof Error) return Promise.reject(reply);

    const value = typeof reply === "function" ? reply(call) : reply;
    const object: FakeReplyObject = typeof value === "string" ? { text: value } : value;
    const text = object.text ?? (object.json === undefined ? "" : JSON.stringify(object.json));
    if (call.stream === true) call.onDelta?.(text);
    const toolCalls: ToolCall[] = (object.toolCalls ?? []).map((tool, index) => ({
      id: tool.id ?? `call_${this.calls.length}_${index + 1}`,
      name: tool.name,
      arguments:
        typeof tool.arguments === "string" ? tool.arguments : JSON.stringify(tool.arguments ?? {}),
    }));
    const usesTools = (call.tools?.length ?? 0) > 0;
    return Promise.resolve({
      text,
      finishReason: object.finishReason ?? "stop",
      ...(object.usage ? { usage: object.usage } : {}),
      api: this.#api,
      raw: { fake: true, agent: call.agent },
      provider: "fake",
      model: "fake",
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      ...(usesTools ? { turn: { type: "assistant" as const, content: text, toolCalls } } : {}),
    });
  }

  async completeJson<T>(call: LLMCall, schema: z.ZodType<T>): Promise<StructuredResult<T>> {
    const result = await this.complete(call);
    const checked =
      result.finishReason === "stop"
        ? checkJson(result.text, zodValidator(schema))
        : { ok: false as const, problems: `Incomplete model output (${result.finishReason}).` };
    if (!checked.ok)
      throw new StructuredOutputError([
        { rung: "native", text: result.text, problem: checked.problems },
      ]);
    return { value: checked.value, result, rung: "native", attempts: [] };
  }
}
