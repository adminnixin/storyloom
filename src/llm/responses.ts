/** Mapping to and from the OpenAI Responses API (`POST /responses`). */
import { z } from "zod";
import type { Capabilities } from "./capabilities.ts";
import { kindForStatus, LLMError } from "./errors.ts";
import { stripThinking } from "./reasoning.ts";
import type {
  BuiltBody,
  FinishReason,
  OutputFormat,
  ParsedResult,
  StreamUpdate,
  Turn,
  Usage,
  WireRequest,
} from "./types.ts";
import { mergeExtraBody } from "./wire.ts";

export function buildResponsesBody(
  request: WireRequest,
  caps: Capabilities,
  extraBody: Readonly<Record<string, unknown>>,
  stream: boolean,
): BuiltBody {
  const input: unknown[] = request.messages.map((message) => ({
    role: message.role,
    content: message.content,
  }));
  for (const turn of request.turns ?? []) input.push(...responsesTurn(turn));
  const body: Record<string, unknown> = { model: request.model, input };
  if (request.tools && request.tools.length > 0) {
    if (!caps.tools)
      throw new LLMError("unsupported", "tool calling is turned off for this provider");
    body.tools = request.tools.map((tool) => ({
      type: "function",
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      ...(tool.strict === undefined ? {} : { strict: tool.strict }),
    }));
    // Without storage the reasoning items must travel with the tool results, so ask for
    // them in the encrypted form that can be sent back.
    if (!request.store && caps.reasoningEffort) body.include = ["reasoning.encrypted_content"];
  }
  if (request.system !== undefined) body.instructions = request.system;
  if (request.maxOutputTokens !== undefined) body.max_output_tokens = request.maxOutputTokens;
  if (request.temperature !== undefined && caps.temperature) body.temperature = request.temperature;
  if (request.reasoningEffort !== undefined && caps.reasoningEffort)
    body.reasoning = { effort: request.reasoningEffort };
  const format = textFormat(request.format);
  if (format !== undefined) body.text = { format };
  if (caps.store) body.store = request.store;
  if (stream) body.stream = true;
  return mergeExtraBody(body, extraBody);
}

/**
 * A turn as input items. An assistant turn from this API is sent back exactly as it came
 * (reasoning, message and function_call items); one from elsewhere is rebuilt.
 */
function responsesTurn(turn: Turn): unknown[] {
  switch (turn.type) {
    case "user":
      return [{ role: "user", content: turn.content }];
    case "assistant":
      if (turn.native?.api === "responses") return turn.native.items;
      return [
        ...(turn.content === "" ? [] : [{ role: "assistant", content: turn.content }]),
        ...turn.toolCalls.map((call) => ({
          type: "function_call",
          call_id: call.id,
          name: call.name,
          arguments: call.arguments,
        })),
      ];
    case "tool_result":
      return [{ type: "function_call_output", call_id: turn.callId, output: turn.output }];
  }
}

function textFormat(format: OutputFormat): Record<string, unknown> | undefined {
  switch (format.type) {
    case "text":
      return undefined;
    case "json_schema":
      return {
        type: "json_schema",
        name: format.name,
        strict: format.strict,
        schema: format.schema,
      };
    case "json_object":
      return { type: "json_object" };
  }
}

const usageSchema = z.looseObject({ input_tokens: z.number(), output_tokens: z.number() });

const responseSchema = z.looseObject({
  status: z.string().nullish(),
  output: z.array(z.unknown()).nullish(),
  output_text: z.string().nullish(),
  incomplete_details: z.looseObject({ reason: z.string().nullish() }).nullish(),
  error: z.looseObject({ message: z.string().nullish(), code: z.string().nullish() }).nullish(),
  usage: usageSchema.nullish(),
});

const messageItemSchema = z.looseObject({
  type: z.literal("message"),
  id: z.string().nullish(),
  phase: z.string().nullish(),
  content: z.array(z.unknown()).nullish(),
});

const partSchema = z.union([
  z.looseObject({ type: z.literal("output_text"), text: z.string() }),
  z.looseObject({ type: z.literal("refusal"), refusal: z.string() }),
]);

/** Reads text, finish reason and usage from a Response object. Reasoning items are ignored. */
export function parseResponsesResult(raw: unknown): ParsedResult {
  const parsed = responseSchema.safeParse(raw);
  if (!parsed.success) throw new LLMError("invalid_response", z.prettifyError(parsed.error));
  const response = parsed.data;

  if (response.status === "failed" || response.status === "cancelled") {
    const message = response.error?.message ?? `response ${response.status}`;
    const code = response.error?.code;
    const kind =
      code === "server_error" ? "server" : code === "rate_limit_exceeded" ? "rate_limit" : "server";
    throw new LLMError(response.status === "cancelled" ? "aborted" : kind, message);
  }

  const messages = (response.output ?? []).flatMap((item) => {
    const message = messageItemSchema.safeParse(item);
    return message.success ? [message.data] : [];
  });
  // Some models write a "commentary" preamble before the "final_answer"; keep only the answer.
  const finals = messages.filter((message) => message.phase === "final_answer");
  const visible = finals.length > 0 ? finals : messages.filter((m) => m.phase !== "commentary");

  let text = "";
  let refused = false;
  for (const message of visible) {
    for (const rawPart of message.content ?? []) {
      const part = partSchema.safeParse(rawPart);
      if (!part.success) continue;
      if (part.data.type === "output_text") text += part.data.text;
      else refused = true;
    }
  }
  if (messages.length === 0 && response.output_text) text = response.output_text;

  const toolCalls = (response.output ?? []).flatMap((item) => {
    const call = functionCallSchema.safeParse(item);
    return call.success
      ? [{ id: call.data.call_id, name: call.data.name, arguments: call.data.arguments ?? "{}" }]
      : [];
  });
  return {
    text: stripThinking(text),
    finishReason: finishReasonOf(response.status, response.incomplete_details?.reason, refused),
    ...usageOf(response.usage),
    ...(toolCalls.length > 0
      ? { toolCalls, native: { api: "responses" as const, items: response.output ?? [] } }
      : {}),
  };
}

const functionCallSchema = z.looseObject({
  type: z.literal("function_call"),
  call_id: z.string(),
  name: z.string(),
  arguments: z.string().nullish(),
});

function finishReasonOf(
  status: string | null | undefined,
  incompleteReason: string | null | undefined,
  refused: boolean,
): FinishReason {
  if (status === "incomplete") return incompleteReason === "content_filter" ? "filtered" : "length";
  return refused ? "filtered" : "stop";
}

function usageOf(usage: z.infer<typeof usageSchema> | null | undefined): { usage?: Usage } {
  return usage ? { usage: { input: usage.input_tokens, output: usage.output_tokens } } : {};
}

const eventSchema = z.looseObject({ type: z.string() });
const deltaEventSchema = z.looseObject({ delta: z.string(), item_id: z.string().nullish() });
const itemAddedSchema = z.looseObject({ item: messageItemSchema.or(z.unknown()) });
const responseEventSchema = z.looseObject({ response: z.unknown() });
const errorEventSchema = z.looseObject({
  message: z.string().nullish(),
  code: z.string().nullish(),
});

/** Per-stream memory: ids of "commentary" message items whose text must be hidden. */
export interface ResponsesStreamState {
  hiddenItems: Set<string>;
}

export function createResponsesStreamState(): ResponsesStreamState {
  return { hiddenItems: new Set() };
}

/** Reads one typed stream event. Throws an LLMError for `error` and `response.failed`. */
export function parseResponsesEvent(event: unknown, state: ResponsesStreamState): StreamUpdate[] {
  const head = eventSchema.safeParse(event);
  if (!head.success) return [];

  switch (head.data.type) {
    case "response.output_item.added": {
      const added = itemAddedSchema.safeParse(event);
      const item = added.success ? messageItemSchema.safeParse(added.data.item) : undefined;
      if (item?.success && item.data.phase === "commentary" && item.data.id)
        state.hiddenItems.add(item.data.id);
      return [];
    }
    case "response.output_text.delta": {
      const delta = deltaEventSchema.safeParse(event);
      if (!delta.success) return [];
      if (delta.data.item_id && state.hiddenItems.has(delta.data.item_id)) return [];
      return [{ kind: "delta", text: delta.data.delta }];
    }
    case "response.completed":
    case "response.incomplete":
    case "response.failed": {
      const done = responseEventSchema.safeParse(event);
      const raw = done.success ? done.data.response : undefined;
      return [{ kind: "end", result: parseResponsesResult(raw), raw }];
    }
    case "error": {
      const error = errorEventSchema.safeParse(event);
      const message = (error.success ? error.data.message : undefined) ?? "stream error";
      const code = error.success ? error.data.code : undefined;
      const kind =
        code === "rate_limit_exceeded"
          ? "rate_limit"
          : code === "server_error" || code === null || code === undefined
            ? "server"
            : kindForStatus(400, message, code);
      throw new LLMError(kind, message);
    }
    default:
      return [];
  }
}
