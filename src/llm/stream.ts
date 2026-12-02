import { LLMError } from "./errors.ts";
import { createThinkingFilter, stripThinking } from "./reasoning.ts";
import type { FinishReason, ParsedResult, StreamUpdate, Usage } from "./types.ts";

export interface CollectOptions {
  /** Longest wait, from the start, for the first piece of text. */
  firstTokenMs: number;
  /** Longest silence allowed once text has started. */
  idleMs: number;
  parse: (event: unknown) => StreamUpdate[];
  /** Responses streams finish with an explicit event; Chat streams finish when the connection closes. */
  endsWithEvent: boolean;
  /** Stops the underlying request (used on timeout). */
  abort: () => void;
  onDelta?: ((text: string) => void) | undefined;
  now?: () => number;
}

export interface StreamOutcome {
  result: ParsedResult;
  raw: unknown;
}

/** Reads a whole stream into one result, enforcing the first-token and idle timeouts. */
export async function collectStream(
  events: AsyncIterable<unknown>,
  options: CollectOptions,
): Promise<StreamOutcome> {
  const now = options.now ?? Date.now;
  const firstTokenDeadline = now() + options.firstTokenMs;
  const iterator = events[Symbol.asyncIterator]();
  const filter = createThinkingFilter();

  let text = "";
  let finishReason: FinishReason | undefined;
  let usage: Usage | undefined;
  let end: { result: ParsedResult; raw: unknown } | undefined;
  let lastEvent: unknown;
  let count = 0;
  let finished = false;

  try {
    while (end === undefined) {
      const wait = text === "" ? Math.max(0, firstTokenDeadline - now()) : options.idleMs;
      const next = await nextWithin(iterator, wait, options.abort);
      if (next.done === true) {
        finished = true;
        break;
      }
      count++;
      lastEvent = next.value;
      for (const update of options.parse(next.value)) {
        if (update.kind === "delta") {
          text += update.text;
          const shown = filter.push(update.text);
          if (shown !== "") options.onDelta?.(shown);
        } else if (update.kind === "finish") {
          finishReason = update.finishReason;
        } else if (update.kind === "usage") {
          usage = update.usage;
        } else if (update.kind === "end") {
          end = update;
        }
      }
    }
  } finally {
    // Do not await: after a timeout the pending read may never settle.
    if (!finished) void Promise.resolve(iterator.return?.()).catch(() => undefined);
  }

  const tail = filter.flush();
  if (tail !== "") options.onDelta?.(tail);

  if (end !== undefined) {
    const finalText = text !== "" ? stripThinking(text) : end.result.text;
    const finalUsage = end.result.usage ?? usage;
    return {
      result: {
        text: finalText,
        finishReason: end.result.finishReason,
        ...(finalUsage ? { usage: finalUsage } : {}),
      },
      raw: end.raw,
    };
  }
  if (!options.endsWithEvent && finishReason !== undefined) {
    return {
      result: { text: stripThinking(text), finishReason, ...(usage ? { usage } : {}) },
      raw: { chunks: count, lastChunk: lastEvent, usage },
    };
  }
  throw new LLMError("stream_dropped", `the stream ended early after ${count} event(s)`);
}

async function nextWithin(
  iterator: AsyncIterator<unknown>,
  ms: number,
  abort: () => void,
): Promise<IteratorResult<unknown>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      abort();
      reject(new LLMError("timeout", `no stream data for ${ms} ms`));
    }, ms);
  });
  try {
    return await Promise.race([iterator.next(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
