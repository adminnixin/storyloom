import { isMap, isNode, isScalar, isSeq, LineCounter, parseDocument, type Document } from "yaml";
import type { z } from "zod";
import { activeI18n, t, type MessageVars } from "../i18n/index.ts";

/** One problem in a YAML file, kept as a message key so it can be shown in any UI language. */
export interface ValidationIssue {
  path: readonly PropertyKey[];
  line?: number;
  column?: number;
  messageKey: string;
  vars: MessageVars;
}

export type YamlParseResult<T> =
  { ok: true; file: string; value: T } | { ok: false; file: string; issues: ValidationIssue[] };

type ZodIssue = z.core.$ZodIssue;

/**
 * Parses YAML text and validates it with `schema`. Never throws for bad input:
 * problems come back as issues that point at a line and column.
 */
export function parseYaml<S extends z.ZodType>(
  text: string,
  file: string,
  schema: S,
): YamlParseResult<z.output<S>> {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, prettyErrors: false });

  if (doc.errors.length > 0) {
    const issues = doc.errors.map((error) => ({
      path: [],
      ...toLinePos(lineCounter, error.pos[0]),
      messageKey: "config.error.yamlSyntax",
      vars: { detail: error.message },
    }));
    return { ok: false, file, issues };
  }

  const raw: unknown = doc.toJS() ?? {};
  const result = schema.safeParse(raw);
  if (result.success) return { ok: true, file, value: result.data };

  const issues = result.error.issues.flatMap((issue) =>
    describeIssue(issue, raw).map((described) => ({
      ...described,
      ...locate(doc, described.path, lineCounter),
    })),
  );
  return { ok: false, file, issues };
}

/** Renders an issue in the active UI language, e.g. `storyloom.config.yaml:12:5  models.default: ...`. */
export function formatIssue(issue: ValidationIssue, file: string): string {
  const vars = { ...issue.vars };
  if (typeof vars.expected === "string" && issue.messageKey === "config.error.invalidType") {
    const typeKey = `config.type.${vars.expected}`;
    if (activeI18n().has(typeKey)) vars.expected = t(typeKey);
  }
  const shown = {
    file,
    path: issue.path.length > 0 ? issue.path.map(String).join(".") : t("config.error.rootPath"),
    message: t(issue.messageKey, vars),
  };
  if (issue.line === undefined) return t("config.error.locationNoLine", shown);
  return t("config.error.location", {
    ...shown,
    line: String(issue.line),
    column: String(issue.column ?? 1),
  });
}

type DescribedIssue = Pick<ValidationIssue, "path" | "messageKey" | "vars">;

function describeIssue(issue: ZodIssue, raw: unknown): DescribedIssue[] {
  const path = [...issue.path];
  switch (issue.code) {
    case "unrecognized_keys":
      // One issue per key, so each points at its own line.
      return issue.keys.map((key) => ({
        path: [...path, key],
        messageKey: "config.error.unknownKey",
        vars: { key },
      }));
    case "invalid_type":
      return [
        valueAt(raw, path) === undefined
          ? { path, messageKey: "config.error.required", vars: {} }
          : { path, messageKey: "config.error.invalidType", vars: { expected: issue.expected } },
      ];
    case "invalid_value":
      return [
        {
          path,
          messageKey: "config.error.invalidValue",
          vars: { values: issue.values.map((value) => String(value)).join(", ") },
        },
      ];
    case "too_small":
      return [
        issue.origin === "string" && Number(issue.minimum) === 1
          ? { path, messageKey: "config.error.empty", vars: {} }
          : { path, messageKey: "config.error.tooSmall", vars: { minimum: Number(issue.minimum) } },
      ];
    case "too_big":
      return [
        { path, messageKey: "config.error.tooBig", vars: { maximum: Number(issue.maximum) } },
      ];
    case "invalid_format":
      if (issue.format === "url")
        return [{ path, messageKey: "config.error.invalidUrl", vars: {} }];
      break;
    case "custom": {
      const params: Record<string, unknown> = issue.params ?? {};
      if (typeof params.i18nKey === "string") {
        return [
          {
            path,
            messageKey: params.i18nKey,
            vars: { ...toMessageVars(params), value: String(valueAt(raw, path)) },
          },
        ];
      }
      break;
    }
    default:
      break;
  }
  return [{ path, messageKey: "config.error.generic", vars: { message: issue.message } }];
}

function toMessageVars(params: Record<string, unknown>): Record<string, string | number> {
  const vars: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === "string" || typeof value === "number") vars[key] = value;
  }
  return vars;
}

function valueAt(raw: unknown, path: readonly PropertyKey[]): unknown {
  let current = raw;
  for (const segment of path) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<PropertyKey, unknown>)[segment];
  }
  return current;
}

/** Finds the line of the deepest YAML node on `path` (the key itself for map entries). */
function locate(
  doc: Document,
  path: readonly PropertyKey[],
  lineCounter: LineCounter,
): { line?: number; column?: number } {
  let node: unknown = doc.contents;
  let offset = isNode(node) ? node.range?.[0] : undefined;

  for (const segment of path) {
    if (isMap(node)) {
      const pair = node.items.find((item) =>
        isScalar(item.key) ? String(item.key.value) === String(segment) : false,
      );
      if (!pair) break;
      if (isNode(pair.key)) offset = pair.key.range?.[0] ?? offset;
      node = pair.value;
    } else if (isSeq(node) && typeof segment === "number") {
      const item = node.items[segment];
      if (!isNode(item)) break;
      offset = item.range?.[0] ?? offset;
      node = item;
    } else {
      break;
    }
  }
  return offset === undefined ? {} : toLinePos(lineCounter, offset);
}

function toLinePos(lineCounter: LineCounter, offset: number): { line: number; column: number } {
  const { line, col } = lineCounter.linePos(offset);
  return { line, column: col };
}
