/**
 * Prompt templates. Only two forms exist, on purpose:
 *   {{path.to.value}}             insert a value (objects are inserted as pretty JSON)
 *   {{#each list}}…{{/each}}      repeat for each item; inside, {{this}} or {{this.field}}
 * A missing variable is an error, never an empty string.
 */

export class TemplateError extends Error {
  /** UI message key, so the CLI can explain the problem in the user's language. */
  readonly messageKey: string;
  readonly variable: string;

  constructor(messageKey: string, variable: string, detail: string) {
    super(detail);
    this.name = "TemplateError";
    this.messageKey = messageKey;
    this.variable = variable;
  }
}

type Node =
  | { kind: "text"; text: string }
  | { kind: "value"; path: string }
  | { kind: "each"; path: string; body: Node[] };

const TAG = /\{\{\s*(#each\s+[\w.]+|\/each|[\w.]+)\s*\}\}/gu;

export function renderTemplate(template: string, vars: Readonly<Record<string, unknown>>): string {
  return renderNodes(parse(template), [vars]);
}

function parse(template: string): Node[] {
  const root: Node[] = [];
  const stack: { path: string; body: Node[] }[] = [];
  const current = (): Node[] => stack.at(-1)?.body ?? root;
  let index = 0;

  for (const match of template.matchAll(TAG)) {
    if (match.index > index)
      current().push({ kind: "text", text: template.slice(index, match.index) });
    index = match.index + match[0].length;
    const tag = match[1] ?? "";
    if (tag.startsWith("#each")) {
      stack.push({ path: tag.slice("#each".length).trim(), body: [] });
    } else if (tag === "/each") {
      const block = stack.pop();
      if (!block)
        throw new TemplateError(
          "template.error.unexpectedClose",
          "",
          "{{/each}} without {{#each}}",
        );
      current().push({ kind: "each", path: block.path, body: block.body });
    } else {
      current().push({ kind: "value", path: tag });
    }
  }
  if (index < template.length) current().push({ kind: "text", text: template.slice(index) });
  const open = stack.at(-1);
  if (open)
    throw new TemplateError(
      "template.error.unclosed",
      open.path,
      `{{#each ${open.path}}} is not closed`,
    );
  return root;
}

function renderNodes(nodes: readonly Node[], scopes: readonly unknown[]): string {
  let out = "";
  for (const node of nodes) {
    if (node.kind === "text") {
      out += node.text;
    } else if (node.kind === "value") {
      out += stringify(lookup(node.path, scopes));
    } else {
      const list = lookup(node.path, scopes);
      if (!Array.isArray(list))
        throw new TemplateError(
          "template.error.notList",
          node.path,
          `"${node.path}" is not a list`,
        );
      for (const item of list as unknown[])
        out += renderNodes(node.body, [...scopes, { this: item }]);
    }
  }
  return out;
}

/** Looks a dotted path up in the innermost scope that has its first segment. */
function lookup(path: string, scopes: readonly unknown[]): unknown {
  const [head = "", ...rest] = path.split(".");
  for (let index = scopes.length - 1; index >= 0; index--) {
    const scope = scopes[index];
    if (!isRecord(scope) || !Object.hasOwn(scope, head)) continue;
    let value: unknown = scope[head];
    for (const segment of rest) {
      if (!isRecord(value) || !Object.hasOwn(value, segment)) return missing(path);
      value = value[segment];
    }
    if (value === undefined) return missing(path);
    return value;
  }
  return missing(path);
}

function missing(path: string): never {
  throw new TemplateError(
    "template.error.missingVariable",
    path,
    `missing template variable "${path}"`,
  );
}

function stringify(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value, null, 2);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}
