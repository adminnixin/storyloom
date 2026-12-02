import { createHash } from "node:crypto";

/** A content version. null is distinct from an existing empty file. */
export function contentHash(text: string | undefined): string | null {
  return text === undefined ? null : createHash("sha256").update(text).digest("hex");
}
