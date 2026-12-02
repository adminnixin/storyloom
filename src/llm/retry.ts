import { setTimeout as delay } from "node:timers/promises";
import { LLMError } from "./errors.ts";

export interface RetryPolicy {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /** A server's `retry-after` is honored up to this long. */
  maxRetryAfterMs: number;
}

export const DEFAULT_BACKOFF = {
  baseDelayMs: 1_000,
  maxDelayMs: 30_000,
  maxRetryAfterMs: 120_000,
} as const;

export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

export const sleep: Sleep = async (ms, signal) => {
  try {
    await delay(ms, undefined, signal ? { signal } : undefined);
  } catch (error) {
    throw new LLMError("aborted", "cancelled while waiting to retry", { cause: error });
  }
};

/** Exponential backoff with full jitter, or the server's `retry-after` when it sent one. */
export function backoffDelay(
  attempt: number,
  retryAfterMs: number | undefined,
  policy: RetryPolicy,
  random: () => number = Math.random,
): number {
  if (retryAfterMs !== undefined) return Math.min(retryAfterMs, policy.maxRetryAfterMs);
  const ceiling = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** attempt);
  return Math.round(random() * ceiling);
}

export interface RetryOptions {
  policy: RetryPolicy;
  sleep?: Sleep;
  random?: () => number;
  signal?: AbortSignal | undefined;
  onRetry?: (error: LLMError, attempt: number, delayMs: number) => void;
}

/** Runs `attempt` until it succeeds, fails with a non-retryable error, or retries run out. */
export async function withRetry<T>(
  attempt: (index: number) => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const wait = options.sleep ?? sleep;
  for (let index = 0; ; index++) {
    try {
      return await attempt(index);
    } catch (error) {
      const retry =
        error instanceof LLMError &&
        error.retryable &&
        index < options.policy.maxRetries &&
        options.signal?.aborted !== true;
      if (!retry) throw error;
      const ms = backoffDelay(index, error.retryAfterMs, options.policy, options.random);
      options.onRetry?.(error, index, ms);
      await wait(ms, options.signal);
    }
  }
}
