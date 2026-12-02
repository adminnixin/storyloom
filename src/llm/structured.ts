/**
 * The structured-output ladder. For a JSON request, try these in order and stop at the first
 * answer that validates:
 *   1. native JSON schema (strict), if supported
 *   2. JSON object mode, with the schema in the prompt
 *   3. a plain prompt with the schema; take the first balanced JSON block
 *   4. one repair call that shows the validation errors
 *   5. fail loudly with every attempt attached; the caller must not write state
 */
import { z } from "zod";
import type { Capabilities } from "./capabilities.ts";
import { isRejection, LLMError } from "./errors.ts";
import type { JSONSchema, LLMResult, Message, OutputFormat } from "./types.ts";

export type LadderRung = "native" | "jsonObject" | "prompt" | "repair";

export interface LadderAttempt {
  rung: LadderRung;
  /** The model's reply, when there was one. */
  text?: string;
  problem: string;
}

/** No rung produced valid JSON. `attempts` holds every raw reply for the run folder. */
export class StructuredOutputError extends LLMError {
  readonly attempts: LadderAttempt[];

  constructor(attempts: LadderAttempt[]) {
    super("invalid_response", `no valid JSON after ${attempts.length} attempt(s)`);
    this.name = "StructuredOutputError";
    this.attempts = attempts;
  }
}

export type Validation<T> = { ok: true; value: T } | { ok: false; problems: string };
export type Validator<T> = (value: unknown) => Validation<T>;

export interface LadderStep {
  rung: LadderRung;
  format: OutputFormat;
  system?: string;
  messages: Message[];
}

export interface LadderOptions<T> {
  caps: Capabilities;
  name: string;
  schema: JSONSchema;
  strict: boolean;
  system?: string | undefined;
  messages: readonly Message[];
  validate: Validator<T>;
  /** The rendered "reply with JSON matching this schema" text. */
  instructions: string;
  /** Renders the repair prompt for a list of problems. */
  repairPrompt: (problems: string) => string;
  call: (step: LadderStep) => Promise<LLMResult>;
}

export interface LadderResult<T> {
  value: T;
  result: LLMResult;
  rung: LadderRung;
  attempts: LadderAttempt[];
}

export async function runLadder<T>(options: LadderOptions<T>): Promise<LadderResult<T>> {
  const { caps, validate } = options;
  const messages = [...options.messages];
  const withSchema = joinSystem(options.system, options.instructions);
  const attempts: LadderAttempt[] = [];
  let last: { text: string; problems: string } | undefined;

  const steps: LadderStep[] = [];
  if (caps.jsonSchema) {
    const format = {
      type: "json_schema",
      name: options.name,
      schema: options.schema,
      strict: options.strict,
    } as const;
    steps.push({ rung: "native", format, messages, ...systemOf(options.system) });
  }
  if (caps.jsonObject)
    steps.push({
      rung: "jsonObject",
      format: { type: "json_object" },
      messages,
      system: withSchema,
    });
  steps.push({ rung: "prompt", format: { type: "text" }, messages, system: withSchema });

  const attempt = async (step: LadderStep): Promise<LadderResult<T> | undefined> => {
    let result: LLMResult;
    try {
      result = await options.call(step);
    } catch (error) {
      // A server that refuses the format (400, unsupported) just moves us down a rung.
      if (!isRejection(error)) throw error;
      attempts.push({ rung: step.rung, problem: error.message });
      return undefined;
    }
    const checked: Validation<T> =
      result.finishReason === "stop"
        ? checkJson(result.text, validate)
        : { ok: false, problems: `Incomplete model output (${result.finishReason}).` };
    if (checked.ok) return { value: checked.value, result, rung: step.rung, attempts };
    const problems =
      result.finishReason === "length"
        ? `${checked.problems}\n(The reply was cut off before it ended.)`
        : checked.problems;
    attempts.push({ rung: step.rung, text: result.text, problem: problems });
    last = { text: result.text, problems };
    return undefined;
  };

  for (const step of steps) {
    const done = await attempt(step);
    if (done) return done;
  }

  if (last !== undefined) {
    const done = await attempt({
      rung: "repair",
      format: caps.jsonObject ? { type: "json_object" } : { type: "text" },
      system: withSchema,
      messages: [
        ...messages,
        { role: "assistant", content: last.text },
        { role: "user", content: options.repairPrompt(last.problems) },
      ],
    });
    if (done) return done;
  }
  throw new StructuredOutputError(attempts);
}

function joinSystem(system: string | undefined, extra: string): string {
  return system === undefined || system === "" ? extra : `${system}\n\n${extra}`;
}

function systemOf(system: string | undefined): { system?: string } {
  return system === undefined ? {} : { system };
}

/** Parses the reply (or the first JSON block in it) and validates it. */
export function checkJson<T>(text: string, validate: Validator<T>): Validation<T> {
  const found = extractJson(text);
  if (!found.found) return { ok: false, problems: "The reply contains no JSON value." };
  return validate(found.value);
}

/** The whole text as JSON, or else the first balanced `{…}` / `[…]` block that parses. */
export function extractJson(text: string): { found: true; value: unknown } | { found: false } {
  try {
    return { found: true, value: JSON.parse(text.trim()) };
  } catch {
    // Not pure JSON; look for a block inside prose or a code fence.
  }
  for (let start = 0; start < text.length; start++) {
    const char = text[start];
    if (char !== "{" && char !== "[") continue;
    const end = balancedEnd(text, start);
    if (end === -1) continue;
    try {
      return { found: true, value: JSON.parse(text.slice(start, end + 1)) };
    } catch {
      continue;
    }
  }
  return { found: false };
}

function balancedEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      if (char === "\\") index++;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
    } else if (char === "{" || char === "[") {
      depth++;
    } else if (char === "}" || char === "]") {
      depth--;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** A validator from a zod schema; problems are written for the model to fix. */
export function zodValidator<T>(schema: z.ZodType<T>): Validator<T> {
  return (value) => {
    const result = schema.safeParse(value);
    return result.success
      ? { ok: true, value: result.data }
      : { ok: false, problems: z.prettifyError(result.error) };
  };
}

/** Accepts any JSON value; used when a caller passes a raw JSON schema without zod. */
export const anyJson: Validator<unknown> = (value) => ({ ok: true, value });

/** JSON Schema for a zod schema, without the `$schema` key some servers reject. */
export function toJsonSchema(schema: z.ZodType): JSONSchema {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema, { io: "output" }) as JSONSchema;
  return rest;
}

/**
 * Lists what keeps a schema from OpenAI strict mode: every object needs
 * `additionalProperties: false` and every property in `required` (use nullable for optional).
 */
export function strictProblems(schema: unknown, path = "$"): string[] {
  if (schema === null || typeof schema !== "object") return [];
  const node = schema as Record<string, unknown>;
  const problems: string[] = [];
  if ("oneOf" in node) problems.push(`${path}: oneOf is not allowed; use anyOf (z.union)`);
  const properties = node.properties;
  if (properties !== null && typeof properties === "object") {
    if (node.additionalProperties !== false)
      problems.push(`${path}: additionalProperties must be false`);
    const required = new Set(Array.isArray(node.required) ? node.required : []);
    for (const key of Object.keys(properties)) {
      if (!required.has(key)) problems.push(`${path}.${key}: must be required (use nullable)`);
    }
  }
  for (const [key, child] of Object.entries(node)) {
    if (key === "properties" && child !== null && typeof child === "object") {
      for (const [name, sub] of Object.entries(child))
        problems.push(...strictProblems(sub, `${path}.${name}`));
    } else if (Array.isArray(child)) {
      child.forEach((sub, index) =>
        problems.push(...strictProblems(sub, `${path}.${key}[${index}]`)),
      );
    } else if (child !== null && typeof child === "object") {
      problems.push(...strictProblems(child, `${path}.${key}`));
    }
  }
  return problems;
}
