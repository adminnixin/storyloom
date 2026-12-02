import type { LLMErrorKind } from "./errors.ts";
import type { ApiKind, FinishReason, Usage } from "./types.ts";

/** One line of `runs/<n>/trace.jsonl`: everything needed to see what a call did. */
export interface TraceEntry {
  time: string;
  agent?: string | undefined;
  /** Why the call was made: "complete", "continue", "json:native", "probe:temperature", ... */
  purpose: string;
  provider: string;
  model: string;
  api: ApiKind;
  stream: boolean;
  attempt: number;
  params: unknown;
  latencyMs: number;
  finishReason?: FinishReason;
  usage?: Usage;
  error?: { kind: LLMErrorKind; message: string; status?: number | undefined };
  raw?: unknown;
}

/** Where trace entries go. The file-backed version lives in src/io/. */
export interface Tracer {
  record(entry: TraceEntry): void | Promise<void>;
}

const SECRET_KEY = /^(api[-_]?key|authorization|x-api-key|password|secret|access[-_]?token)$/iu;
const REDACTED = "[REDACTED]";

/**
 * Returns a deep copy with secrets removed: values under secret-looking keys, and every
 * occurrence of a known secret value (the API keys in use), wherever it appears.
 */
export function redactSecrets<T>(value: T, secrets: readonly string[]): T {
  const known = secrets.filter((secret) => secret.length >= 8);
  const scrub = (text: string): string =>
    known.reduce((result, secret) => result.replaceAll(secret, REDACTED), text);

  const visit = (node: unknown): unknown => {
    if (typeof node === "string") return scrub(node);
    if (Array.isArray(node)) return node.map(visit);
    if (node !== null && typeof node === "object") {
      const copy: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(node)) {
        copy[key] = SECRET_KEY.test(key) ? REDACTED : visit(child);
      }
      return copy;
    }
    return node;
  };
  return visit(value) as T;
}
