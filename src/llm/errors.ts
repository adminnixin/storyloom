export type LLMErrorKind =
  | "auth"
  | "quota"
  | "bad_request"
  | "not_found"
  | "unsupported"
  | "rate_limit"
  | "server"
  | "timeout"
  | "network"
  | "stream_dropped"
  | "aborted"
  | "invalid_response"
  | "missing_key"
  | "context_limit"
  | "incomplete_output"
  | "unknown";

/** Only these are worth another try: rate limits, server errors, timeouts and dropped streams. */
const RETRYABLE: ReadonlySet<LLMErrorKind> = new Set([
  "rate_limit",
  "server",
  "timeout",
  "network",
  "stream_dropped",
]);

export interface LLMErrorOptions {
  status?: number;
  retryAfterMs?: number;
  provider?: string;
  cause?: unknown;
}

/**
 * Every failure from src/llm/ is an LLMError. `message` holds the server's own detail
 * (usually English); the CLI shows `llm.error.<kind>` in the UI language around it.
 */
export class LLMError extends Error {
  readonly kind: LLMErrorKind;
  readonly status: number | undefined;
  readonly retryAfterMs: number | undefined;
  provider: string | undefined;

  constructor(kind: LLMErrorKind, message: string, options: LLMErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "LLMError";
    this.kind = kind;
    this.status = options.status;
    this.retryAfterMs = options.retryAfterMs;
    this.provider = options.provider;
  }

  get retryable(): boolean {
    return RETRYABLE.has(this.kind);
  }
}

const UNSUPPORTED_MESSAGE =
  /unsupported|not supported|not implemented|unknown (url|endpoint|route|path)|no route|invalid url/iu;

/** Picks an error kind from an HTTP status and the server's message. */
export function kindForStatus(status: number, message: string, code?: string | null): LLMErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 404) return "not_found";
  if (status === 405 || status === 501) return "unsupported";
  if (status === 408) return "timeout";
  if (status === 429) return code === "insufficient_quota" ? "quota" : "rate_limit";
  if (status >= 500) return "server";
  if ((status === 400 || status === 422) && UNSUPPORTED_MESSAGE.test(message)) return "unsupported";
  return "bad_request";
}

/**
 * True when the server refused this particular request shape (an unknown parameter or format),
 * so a simpler request may still work. A 404 is not one: the model or URL itself is wrong.
 */
export function isRejection(error: unknown): error is LLMError {
  return (
    error instanceof LLMError && (error.kind === "bad_request" || error.kind === "unsupported")
  );
}
