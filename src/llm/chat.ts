/** Mapping to and from the Chat Completions API (`POST /chat/completions`). */
import { z } from "zod";
import type { Capabilities } from "./capabilities.ts";
import { LLMError } from "./errors.ts";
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

export function buildChatBody(
  request: WireRequest,
  caps: Capabilities,
  extraBody: Readonly<Record<string, unknown>>,
  stream: boolean,
): BuiltBody {
  const messages: Record<string, unknown>[] = [];
  if (request.system !== undefined)
    messages.push({ role: caps.systemRole, content: request.system });
  for (const message of request.messages)
    messages.push({ role: message.role, content: message.content });
  for (const turn of request.turns ?? []) messages.push(chatTurn(turn));

  const body: Record<string, unknown> = { model: request.model, messages };
  if (request.tools && request.tools.length > 0) {
    if (!caps.tools)
      throw new LLMError("unsupported", "tool calling is turned off for this provider");
    body.tools = request.tools.map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        ...(tool.strict === undefined ? {} : { strict: tool.strict }),
      },
    }));
  }
  if (request.maxOutputTokens !== undefined) body[caps.maxTokensParam] = request.maxOutputTokens;
  if (request.temperature !== undefined && caps.temperature) body.temperature = request.temperature;
  if (request.reasoningEffort !== undefined && caps.reasoningEffort)
    body.reasoning_effort = request.reasoningEffort;
  const format = responseFormat(request.format);
  if (format !== undefined) body.response_format = format;
  if (caps.store) body.store = request.store;
  if (stream) {
    body.stream = true;
    if (caps.streamUsage) body.stream_options = { include_usage: true };
  }
  return mergeExtraBody(body, extraBody);
}

/** A turn as a chat message: tool calls ride on the assistant message, results use role "tool". */
function chatTurn(turn: Turn): Record<string, unknown> {
  switch (turn.type) {
    case "user":
      return { role: "user", content: turn.content };
    case "assistant":
      return {
        role: "assistant",
        content: turn.content === "" ? null : turn.content,
        ...(turn.toolCalls.length > 0
          ? {
              tool_calls: turn.toolCalls.map((call) => ({
                id: call.id,
                type: "function",
                function: { name: call.name, arguments: call.arguments },
              })),
            }
          : {}),
      };
    case "tool_result":
      return { role: "tool", tool_call_id: turn.callId, content: turn.output };
  }
}

function responseFormat(format: OutputFormat): Record<string, unknown> | undefined {
  switch (format.type) {
    case "text":
      return undefined;
    case "json_schema":
      return {
        type: "json_schema",
        json_schema: { name: format.name, strict: format.strict, schema: format.schema },
      };
    case "json_object":
      return { type: "json_object" };
  }
}

const usageSchema = z.looseObject({ prompt_tokens: z.number(), completion_tokens: z.number() });

/** Content is usually a string; a few servers send an array of text parts instead. */
const contentSchema = z
  .union([
    z.string(),
    z.array(z.looseObject({ type: z.string().nullish(), text: z.string().nullish() })),
  ])
  .nullish();

const toolCallSchema = z.looseObject({
  id: z.string().nullish(),
  function: z.looseObject({ name: z.string(), arguments: z.string().nullish() }),
});

const completionSchema = z.looseObject({
  choices: z.array(
    z.looseObject({
      message: z
        .looseObject({
          content: contentSchema,
          refusal: z.string().nullish(),
          tool_calls: z.array(toolCallSchema).nullish(),
        })
        .nullish(),
      finish_reason: z.string().nullish(),
    }),
  ),
  usage: usageSchema.nullish(),
});

const chunkSchema = z.looseObject({
  choices: z
    .array(
      z.looseObject({
        delta: z.looseObject({ content: contentSchema }).nullish(),
        finish_reason: z.string().nullish(),
      }),
    )
    .nullish(),
  usage: usageSchema.nullish(),
});

/** Reads text, finish reason and usage. `reasoning_content` and similar fields are ignored. */
export function parseChatResult(raw: unknown): ParsedResult {
  const parsed = completionSchema.safeParse(raw);
  if (!parsed.success) throw new LLMError("invalid_response", z.prettifyError(parsed.error));
  const choice = parsed.data.choices[0];
  if (choice === undefined) throw new LLMError("invalid_response", "response has no choices");

  const text = contentText(choice.message?.content);
  const refused = text === "" && Boolean(choice.message?.refusal);
  // Some compatible servers leave out the id; the result must still find its call.
  const toolCalls = (choice.message?.tool_calls ?? []).map((call, index) => ({
    id: call.id || `call_${index + 1}`,
    name: call.function.name,
    arguments: call.function.arguments ?? "{}",
  }));
  return {
    text: stripThinking(text),
    finishReason: refused ? "filtered" : finishReasonOf(choice.finish_reason),
    ...usageOf(parsed.data.usage),
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
  };
}

/** Reads one stream chunk. A chunk can carry text, the finish reason and usage at once. */
export function parseChatChunk(chunk: unknown): StreamUpdate[] {
  const parsed = chunkSchema.safeParse(chunk);
  if (!parsed.success) return [];
  const updates: StreamUpdate[] = [];
  const choice = parsed.data.choices?.[0];
  const text = contentText(choice?.delta?.content);
  if (text !== "") updates.push({ kind: "delta", text });
  if (choice?.finish_reason)
    updates.push({ kind: "finish", finishReason: finishReasonOf(choice.finish_reason) });
  const usage = usageOf(parsed.data.usage).usage;
  if (usage) updates.push({ kind: "usage", usage });
  return updates;
}

function contentText(content: z.infer<typeof contentSchema>): string {
  if (typeof content === "string") return content;
  if (!content) return "";
  return content
    .map((part) => (part.type === "text" || !part.type ? (part.text ?? "") : ""))
    .join("");
}

function finishReasonOf(reason: string | null | undefined): FinishReason {
  if (reason === "length") return "length";
  if (reason === "content_filter") return "filtered";
  return "stop";
}

function usageOf(usage: z.infer<typeof usageSchema> | null | undefined): { usage?: Usage } {
  return usage ? { usage: { input: usage.prompt_tokens, output: usage.completion_tokens } } : {};
}
