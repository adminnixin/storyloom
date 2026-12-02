/**
 * Some local models write their reasoning into the answer as <think>…</think>.
 * Reasoning never belongs in prose, so it is removed here.
 */

const BLOCK = /<(think|thinking)>[\s\S]*?(?:<\/\1>|$)/gu;
const ORPHAN_CLOSE = /<\/(?:think|thinking)>/u;
const OPEN_TAGS = ["<think>", "<thinking>"] as const;
const CLOSE_TAGS = ["</think>", "</thinking>"] as const;

/**
 * Removes reasoning blocks from a finished answer. An unclosed block runs to the end.
 * A lone closing tag means the chat template opened the block for the model,
 * so everything before it is reasoning too.
 */
export function stripThinking(text: string): string {
  let result = text.replace(BLOCK, "");
  const orphan = ORPHAN_CLOSE.exec(result);
  if (orphan) result = result.slice(orphan.index + orphan[0].length);
  return result === text ? text : result.replace(/^\s+/u, "");
}

/**
 * The streaming version: hides reasoning blocks from live output even when a tag is split
 * across two chunks. Used only for display; the final text comes from `stripThinking`.
 */
export function createThinkingFilter(): { push(delta: string): string; flush(): string } {
  let buffer = "";
  let inside = false;
  let trimNext = false;

  const emit = (text: string): string => {
    if (!trimNext) return text;
    const trimmed = text.replace(/^\s+/u, "");
    if (trimmed !== "") trimNext = false;
    return trimmed;
  };

  return {
    push(delta) {
      buffer += delta;
      let out = "";
      for (;;) {
        const tags = inside ? CLOSE_TAGS : OPEN_TAGS;
        const found = earliest(buffer, tags);
        if (found) {
          if (!inside) out += emit(buffer.slice(0, found.index));
          buffer = buffer.slice(found.index + found.tag.length);
          inside = !inside;
          if (!inside) trimNext = true;
          continue;
        }
        // Hold back a possible partial tag at the end, e.g. "<thi".
        const hold = partialTagLength(buffer, tags);
        if (!inside) out += emit(buffer.slice(0, buffer.length - hold));
        buffer = buffer.slice(buffer.length - hold);
        return out;
      }
    },
    flush() {
      const rest = inside ? "" : emit(buffer);
      buffer = "";
      return rest;
    },
  };
}

function earliest(
  text: string,
  tags: readonly string[],
): { index: number; tag: string } | undefined {
  let best: { index: number; tag: string } | undefined;
  for (const tag of tags) {
    const index = text.indexOf(tag);
    if (index !== -1 && (best === undefined || index < best.index)) best = { index, tag };
  }
  return best;
}

function partialTagLength(text: string, tags: readonly string[]): number {
  let longest = 0;
  for (const tag of tags) {
    for (let length = Math.min(tag.length - 1, text.length); length > longest; length--) {
      if (text.endsWith(tag.slice(0, length))) {
        longest = length;
        break;
      }
    }
  }
  return longest;
}
