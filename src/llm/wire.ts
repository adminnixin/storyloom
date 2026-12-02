import type { BuiltBody } from "./types.ts";

/** extraBody may not replace these: they carry the request itself. */
export const RESERVED_EXTRA_BODY_KEYS: ReadonlySet<string> = new Set([
  "model",
  "input",
  "messages",
  "instructions",
  "stream",
  "store",
]);

/** Merges a provider's `extraBody` into a request body. Reserved keys are reported, not merged. */
export function mergeExtraBody(
  body: Record<string, unknown>,
  extraBody: Readonly<Record<string, unknown>>,
): BuiltBody {
  const merged = { ...body };
  const ignoredKeys: string[] = [];
  for (const [key, value] of Object.entries(extraBody)) {
    if (RESERVED_EXTRA_BODY_KEYS.has(key)) ignoredKeys.push(key);
    else merged[key] = value;
  }
  return { body: merged, ignoredKeys };
}
