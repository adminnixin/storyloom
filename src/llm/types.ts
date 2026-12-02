/** The one request/result shape every agent uses. Agents never know which API is behind it. */

export type Role = "user" | "assistant";

export interface Message {
  role: Role;
  content: string;
}

export type JSONSchema = { [key: string]: unknown };

export interface JsonFormat {
  name: string;
  schema: JSONSchema;
  strict?: boolean;
}

/** A function the model may call. `parameters` is a JSON schema for its arguments. */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: JSONSchema;
  /** Ask the API to follow the schema exactly (it must then be strict-compatible). */
  strict?: boolean;
}

/** A call the model asked for. `arguments` is the JSON text the model wrote, not yet checked. */
export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

/**
 * One step of a conversation with tools, after `messages`:
 * - `assistant`: what the model said and the tools it called. Put back exactly as
 *   LLMResult.turn returned it, so `native` (API-specific items, e.g. reasoning) survives;
 * - `tool_result`: what the code answered to one call.
 */
export type Turn =
  | { type: "user"; content: string }
  | { type: "assistant"; content: string; toolCalls: ToolCall[]; native?: NativeItems }
  | { type: "tool_result"; callId: string; name: string; output: string };

/** Items only the API that produced them understands. Never read outside src/llm/. */
export interface NativeItems {
  api: ApiKind;
  items: unknown[];
}

export interface LLMRequest {
  system?: string;
  messages: Message[];
  /** The conversation so far with tools (after `messages`). */
  turns?: Turn[];
  /** Functions the model may call. Needs the provider's `tools` capability. */
  tools?: ToolSpec[];
  maxOutputTokens?: number;
  temperature?: number;
  /** e.g. "none" | "low" | "medium" | "high"; passed through as is. */
  reasoningEffort?: string;
  json?: JsonFormat;
  stream?: boolean;
  signal?: AbortSignal;
  /** Called with each new piece of visible text while streaming. */
  onDelta?: (text: string) => void;
}

export type FinishReason = "stop" | "length" | "filtered" | "error";

export interface Usage {
  input: number;
  output: number;
}

export type ApiKind = "responses" | "chat";

export interface LLMResult {
  /** Final visible text only, never reasoning. */
  text: string;
  finishReason: FinishReason;
  usage?: Usage;
  api: ApiKind;
  /** Kept in the trace; never parsed outside src/llm/. */
  raw: unknown;
  provider: string;
  model: string;
  /** The tools the model asked to call (only with `tools` in the request). */
  toolCalls?: ToolCall[];
  /** This answer as a turn, to append to `turns` for the next call. */
  turn?: Extract<Turn, { type: "assistant" }>;
}

/** What the transports actually send: the request after routing and capability checks. */
export type OutputFormat =
  | { type: "text" }
  | { type: "json_schema"; name: string; schema: JSONSchema; strict: boolean }
  | { type: "json_object" };

export interface WireRequest {
  model: string;
  system?: string;
  messages: readonly Message[];
  maxOutputTokens?: number;
  temperature?: number;
  reasoningEffort?: string;
  format: OutputFormat;
  /** The project's `privacy.store` setting. */
  store: boolean;
  turns?: readonly Turn[];
  tools?: readonly ToolSpec[];
}

/** A wire body plus the extraBody keys that were dropped because they are reserved. */
export interface BuiltBody {
  body: Record<string, unknown>;
  ignoredKeys: string[];
}

/** A non-streaming result, parsed from either API. */
export interface ParsedResult {
  text: string;
  finishReason: FinishReason;
  usage?: Usage;
  toolCalls?: ToolCall[];
  /** Responses API: the output items to send back with the tool results. */
  native?: NativeItems;
}

/** What a transport understood from one stream event. */
export type StreamUpdate =
  | { kind: "delta"; text: string }
  | { kind: "finish"; finishReason: FinishReason }
  | { kind: "usage"; usage: Usage }
  | { kind: "end"; result: ParsedResult; raw: unknown }
  | { kind: "ignore" };

/** Reports a non-fatal problem as a UI message key; the CLI shows it in the UI language. */
export type Warn = (messageKey: string, vars: Readonly<Record<string, string | number>>) => void;

export function addUsage(a: Usage | undefined, b: Usage | undefined): Usage | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return { input: a.input + b.input, output: a.output + b.output };
}
