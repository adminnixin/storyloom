import type { TraceEntry, Tracer } from "../llm/trace.ts";
import { appendTextFile } from "./fs.ts";

export interface FileTracer extends Tracer {
  readonly file: string;
  /** Resolves when every entry recorded so far is on disk. */
  flush(): Promise<void>;
}

/** Appends each entry as one JSON line (e.g. `runs/0001/trace.jsonl`), in call order. */
export function createJsonlTracer(file: string): FileTracer {
  let chain: Promise<void> = Promise.resolve();
  return {
    file,
    record(entry: TraceEntry) {
      const line = `${JSON.stringify(entry)}\n`;
      // One failed write must not block the ones after it.
      chain = chain.catch(() => undefined).then(() => appendTextFile(file, line));
      return chain;
    },
    flush: () => chain.catch(() => undefined),
  };
}
