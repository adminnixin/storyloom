import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { YamlEditor } from "../../src/config/edit.ts";
import { packageDefaultsDir } from "../../src/io/paths.ts";

/** Parsed YAML, loosely typed for assertions. */
interface Parsed {
  providers: Record<string, { models?: unknown; enabled?: boolean }>;
  models: { routes: unknown };
  [key: string]: unknown;
}
const parse = (text: string) => parseYaml(text) as Parsed;

const shipped = () => readFile(path.join(packageDefaultsDir, "storyloom.config.yaml"), "utf8");

/** Lines in `after` that are not in `before`, and the other way round. */
function lineDiff(before: string, after: string) {
  const a = before.split("\n");
  const b = after.split("\n");
  return {
    added: b.filter((line) => !a.includes(line)),
    removed: a.filter((line) => !b.includes(line)),
  };
}

describe("YamlEditor", () => {
  it("replaces a value inside a flow map and keeps every other line", async () => {
    const before = await shipped();
    const editor = new YamlEditor(before);
    editor.set(["models", "default", "model"], "gpt-x");
    expect(lineDiff(before, editor.text)).toEqual({
      added: ["  default: { provider: openai, model: gpt-x }"],
      removed: ['  default: { provider: openai, model: "<model-name>" }'],
    });
  });

  it("adds a route under a section that has only comments, keeping the examples", async () => {
    const before = await shipped();
    const editor = new YamlEditor(before);
    editor.set(
      ["models", "routes", "writer"],
      { provider: "local", model: "qwen3" },
      { flow: true },
    );
    const { added, removed } = lineDiff(before, editor.text);
    expect(removed).toEqual([]);
    expect(added).toEqual(["    writer: { provider: local, model: qwen3 }"]);
    expect(editor.text).toContain("    # writer:   { provider: openai");
    expect(parse(editor.text).models.routes).toEqual({
      writer: { provider: "local", model: "qwen3" },
    });

    editor.set(
      ["models", "routes", "auditor"],
      { provider: "local", model: "small" },
      { flow: true },
    );
    editor.set(["models", "routes", "writer", "model"], "qwen3-max");
    expect(parse(editor.text).models.routes).toEqual({
      writer: { provider: "local", model: "qwen3-max" },
      auditor: { provider: "local", model: "small" },
    });
  });

  it("adds and removes a whole provider as block lines", async () => {
    const before = await shipped();
    const editor = new YamlEditor(before);
    editor.set(["providers", "deepseek"], {
      label: "DeepSeek",
      baseURL: "https://api.deepseek.com",
      apiKeyEnv: "DEEPSEEK_API_KEY",
      api: "chat",
      models: ["deepseek-chat"],
    });
    const data = parse(editor.text);
    expect(Object.keys(data.providers)).toEqual(["openai", "local", "deepseek"]);
    expect(lineDiff(before, editor.text).removed).toEqual([]);
    expect(editor.text).toContain("  deepseek:\n    label: DeepSeek\n");

    editor.set(["providers", "deepseek", "models"], ["deepseek-chat", "deepseek-reasoner"]);
    expect(parse(editor.text).providers.deepseek?.models).toEqual([
      "deepseek-chat",
      "deepseek-reasoner",
    ]);
    editor.set(["providers", "deepseek", "enabled"], false);
    expect(parse(editor.text).providers.deepseek?.enabled).toBe(false);

    editor.delete(["providers", "deepseek"]);
    expect(editor.text).toBe(before);
  });

  it("keeps Windows line breaks and reads values back", () => {
    const editor = new YamlEditor("a:\r\n  b: 1 # keep\r\n");
    editor.set(["a", "c"], "x");
    editor.set(["a", "b"], 2);
    expect(editor.text).toBe("a:\r\n  b: 2 # keep\r\n  c: x\r\n");
    expect(editor.get(["a"])).toEqual({ b: 2, c: "x" });
    expect(editor.get(["nope"])).toBeUndefined();
  });

  it("creates missing parents and edits flow maps whole", () => {
    const editor = new YamlEditor("x: { a: 1 }\n");
    editor.set(["x", "b"], 2);
    editor.set(["y", "z"], true);
    editor.delete(["x", "a"]);
    expect(parse(editor.text)).toEqual({ x: { b: 2 }, y: { z: true } });
  });
});
