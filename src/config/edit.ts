/**
 * Changes a YAML file the author owns while keeping their layout and comments.
 *
 * A full parse-and-print would realign comments and reflow lines everywhere, so each edit
 * here only touches the text of the value it changes: a scalar is replaced in place, a new
 * key is inserted as new lines under its parent, a removed key takes its own lines with it.
 * Flow collections (`{ a: 1 }`) are rewritten as a whole, since they hold no comments.
 */
import { isMap, isScalar, isSeq, parseDocument, stringify, type Node, type YAMLMap } from "yaml";

export type YamlPath = readonly string[];

export interface SetOptions {
  /** Write a new collection in flow style: `{ provider: local, model: m }`. */
  flow?: boolean;
}

export class YamlEditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "YamlEditError";
  }
}

export class YamlEditor {
  #text: string;
  readonly #eol: string;

  constructor(text: string) {
    this.#text = text;
    this.#eol = text.includes("\r\n") ? "\r\n" : "\n";
  }

  get text(): string {
    return this.#text;
  }

  /** The current value at `path` as plain data, or undefined. */
  get(path: YamlPath): unknown {
    const node = this.#doc().getIn(path, true) as Node | undefined;
    return node === undefined || node === null ? undefined : (node.toJSON() as unknown);
  }

  /** Sets the value at `path`, creating the keys on the way. */
  set(path: YamlPath, value: unknown, options: SetOptions = {}): void {
    if (path.length === 0) throw new YamlEditError("cannot replace the whole document");
    const doc = this.#doc();
    let parent: Node | null = doc.contents;
    let parentKeyLine: number | undefined;
    let depth = 0;

    // Walk down as far as the keys exist.
    for (; depth < path.length; depth++) {
      if (!isMap(parent)) break;
      const pair = findPair(parent, path[depth] ?? "");
      if (!pair) break;
      if (depth === path.length - 1) {
        this.#replaceValue(parent, pair, value, options);
        return;
      }
      parentKeyLine = rangeOf(pair.key)?.[0];
      parent = pair.value as Node | null;
    }

    const rest = path.slice(depth);
    const nested = rest.slice(1).reduceRight<unknown>((inner, key) => ({ [key]: inner }), value);
    const key = rest[0] ?? "";

    if (isMap(parent) && parent.flow !== true) {
      this.#insertPair(parent, key, nested, options);
    } else if (isMap(parent)) {
      const merged = { ...(parent.toJSON() as Record<string, unknown>), [key]: nested };
      this.#splice(rangeOf(parent), flowText(merged));
    } else if (parent === null || (isScalar(parent) && parent.value === null)) {
      // An empty section (`routes:` with only comments under it): add right below the key.
      if (parentKeyLine === undefined)
        throw new YamlEditError(`no place to add "${path.join(".")}"`);
      const range = parent === null ? undefined : rangeOf(parent);
      if (range && range[1] > range[0]) this.#splice(range, "");
      const keyStart = parentKeyLine;
      const indent = columnOf(this.#text, keyStart) + 2;
      const at = lineEndAfter(this.#text, keyStart);
      this.#insertAt(at, blockLines(key, nested, indent, options, this.#eol));
    } else {
      throw new YamlEditError(`"${path.slice(0, depth).join(".")}" is not a map`);
    }
  }

  /** Removes the key at `path`. Does nothing when it is not there. */
  delete(path: YamlPath): void {
    const doc = this.#doc();
    const parent = (path.length === 1 ? doc.contents : doc.getIn(path.slice(0, -1), true)) as
      Node | null | undefined;
    if (!isMap(parent)) return;
    const key = path.at(-1) ?? "";
    const pair = findPair(parent, key);
    if (!pair) return;
    if (parent.flow === true) {
      const rest = { ...(parent.toJSON() as Record<string, unknown>) };
      delete rest[key];
      this.#splice(rangeOf(parent), flowText(rest));
      return;
    }
    const keyRange = rangeOf(pair.key);
    if (!keyRange) return;
    const start = lineStart(this.#text, keyRange[0]);
    const valueRange = rangeOf(pair.value);
    const end = lineEndAfter(this.#text, valueRange ? valueRange[1] : keyRange[1]);
    this.#text = this.#text.slice(0, start) + this.#text.slice(end);
  }

  #doc() {
    const doc = parseDocument(this.#text);
    if (doc.errors.length > 0) throw new YamlEditError(doc.errors[0]?.message ?? "invalid YAML");
    return doc;
  }

  #replaceValue(
    parent: YAMLMap,
    pair: { key: unknown; value: unknown },
    value: unknown,
    options: SetOptions,
  ): void {
    const node = pair.value as Node | null;
    const range = rangeOf(node);
    const simple = value === null || typeof value !== "object";
    if (parent.flow === true) {
      const merged = { ...(parent.toJSON() as Record<string, unknown>) };
      merged[String((pair.key as { value?: unknown }).value)] = value;
      this.#splice(rangeOf(parent), flowText(merged));
      return;
    }
    if (
      range &&
      range[1] > range[0] &&
      (simple ||
        options.flow === true ||
        (isMap(node) && node.flow === true) ||
        (isSeq(node) && node.flow === true))
    ) {
      // Inline: a scalar or a flow collection on the key's own line.
      this.#splice(range, simple ? scalarText(value) : flowText(value));
      return;
    }
    // A block value (or an empty one): replace the key's lines with freshly written ones.
    const keyRange = rangeOf(pair.key);
    if (!keyRange) throw new YamlEditError("key without a position");
    const start = lineStart(this.#text, keyRange[0]);
    const end = lineEndAfter(this.#text, range && range[1] > range[0] ? range[1] : keyRange[1]);
    const key = String((pair.key as { value?: unknown }).value);
    const indent = columnOf(this.#text, keyRange[0]);
    this.#text =
      this.#text.slice(0, start) +
      blockLines(key, value, indent, options, this.#eol) +
      this.#text.slice(end);
  }

  #insertPair(map: YAMLMap, key: string, value: unknown, options: SetOptions): void {
    const last = map.items.at(-1);
    const first = map.items[0];
    const firstKey = first ? rangeOf(first.key) : undefined;
    const indent = firstKey ? columnOf(this.#text, firstKey[0]) : 0;
    let at: number;
    if (last) {
      const valueRange = rangeOf(last.value);
      const keyRange = rangeOf(last.key);
      at = lineEndAfter(this.#text, valueRange ? valueRange[1] : (keyRange?.[1] ?? 0));
    } else {
      at = this.#text.length;
    }
    this.#insertAt(at, blockLines(key, value, indent, options, this.#eol));
  }

  #insertAt(at: number, lines: string): void {
    const before = this.#text.slice(0, at);
    const glue = before === "" || before.endsWith("\n") ? "" : this.#eol;
    this.#text = before + glue + lines + this.#text.slice(at);
  }

  #splice(range: Range | undefined, replacement: string): void {
    if (!range) throw new YamlEditError("value without a position");
    const [start, end] = range;
    // Keep a trailing comment or line break that the value's range may include.
    let stop = end;
    while (stop > start && /\s/u.test(this.#text[stop - 1] ?? "")) stop--;
    this.#text = this.#text.slice(0, start) + replacement + this.#text.slice(stop);
  }
}

function findPair(map: YAMLMap, key: string) {
  return map.items.find((pair) => isScalar(pair.key) && String(pair.key.value) === key);
}

type Range = readonly [number, number, number];

function rangeOf(node: unknown): Range | undefined {
  return node !== null && typeof node === "object" && "range" in node
    ? ((node as { range?: Range | null }).range ?? undefined)
    : undefined;
}

function lineStart(text: string, at: number): number {
  return text.lastIndexOf("\n", at - 1) + 1;
}

function columnOf(text: string, at: number): number {
  return at - lineStart(text, at);
}

/** The start of the line after the one that `at` ends on. */
function lineEndAfter(text: string, at: number): number {
  if (at > 0 && text[at - 1] === "\n") return at;
  const next = text.indexOf("\n", at);
  return next === -1 ? text.length : next + 1;
}

function scalarText(value: unknown): string {
  return stringify(value).trimEnd();
}

function flowText(value: unknown): string {
  return stringify(value, { collectionStyle: "flow", lineWidth: 0 }).trimEnd();
}

/** `key: value` as lines at `indent`, ending with a line break. */
function blockLines(
  key: string,
  value: unknown,
  indent: number,
  options: SetOptions,
  eol: string,
): string {
  const text =
    options.flow === true && value !== null && typeof value === "object"
      ? `${scalarText(key)}: ${flowText(value)}`
      : stringify({ [key]: value }, { indent: 2, lineWidth: 0 }).trimEnd();
  const pad = " ".repeat(indent);
  return `${text
    .split("\n")
    .map((line) => (line === "" ? line : pad + line))
    .join(eol)}${eol}`;
}
