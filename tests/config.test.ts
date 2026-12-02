import { readFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  formatConfigIssue,
  parseConfig,
  peekUiLocale,
  type ConfigIssue,
} from "../src/config/load.ts";
import { packageDefaultsDir } from "../src/io/paths.ts";
import { useEnglish } from "./helpers.ts";

const FILE = "storyloom.config.yaml";

const minimal = `
providers:
  main:
    baseURL: https://api.example.com/v1
    apiKeyEnv: MAIN_KEY
models:
  default: { provider: main, model: "<model-name>" }
`;

function issuesOf(text: string): ConfigIssue[] {
  const result = parseConfig(text, FILE);
  if (result.ok) throw new Error("expected the config to be invalid");
  return result.issues;
}

beforeAll(useEnglish);

describe("parseConfig", () => {
  it("accepts the shipped default config", async () => {
    const text = await readFile(path.join(packageDefaultsDir, "storyloom.config.yaml"), "utf8");
    const result = parseConfig(text, FILE);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.providers.openai?.api).toBe("responses");
    expect(result.config.providers.local?.apiKeyEnv).toBeNull();
    expect(result.config.models.routes).toEqual({});
    expect(result.config.models.contextWindow).toEqual({});
  });

  it("fills defaults so a minimal config is enough", () => {
    const result = parseConfig(minimal, FILE);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.ui.locale).toBe("auto");
    expect(result.config.prompts.locale).toBe("en");
    expect(result.config.privacy.store).toBe(false);
    expect(result.config.plugins.enabled).toBe(false);
    expect(result.config.pipeline).toEqual({
      file: "pipeline.yaml",
      maxRevisions: 1,
      requireEvidence: true,
      blockingIssues: "require-approval",
      requiredAuditDimensions: [],
    });
    expect(result.config.providers.main).toMatchObject({
      api: "auto",
      maxConcurrent: 2,
      capabilities: {},
      extraBody: {},
    });
  });

  it("treats an empty section as unset", () => {
    const result = parseConfig(`ui:\nprivacy:\n${minimal}`, FILE);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.config.ui.locale).toBe("auto");
  });

  it("allows partial routes that inherit from the default model", () => {
    const result = parseConfig(`${minimal}  routes:\n    auditor: { temperature: 0 }\n`, FILE);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.config.models.routes.auditor).toEqual({ temperature: 0 });
  });

  it("points at the line of an unknown key", () => {
    const [issue, ...rest] = issuesOf(`${minimal}privcy:\n  store: true\n`);
    expect(rest).toEqual([]);
    expect(issue).toMatchObject({
      path: ["privcy"],
      line: 8,
      column: 1,
      messageKey: "config.error.unknownKey",
    });
    expect(formatConfigIssue(issue!, FILE)).toBe(
      'storyloom.config.yaml:8:1  privcy: Unknown setting "privcy". Check the spelling.',
    );
  });

  it("reports a missing required section", () => {
    const issues = issuesOf("providers: {}\n");
    expect(issues).toEqual([
      expect.objectContaining({ path: ["models"], messageKey: "config.error.required" }),
    ]);
  });

  it("reports wrong types, bad enums, bad URLs and bad numbers in the user's words", () => {
    const text = `
providers:
  main:
    baseURL: ftp://example.com
    api: graphql
    maxConcurrent: 0
    apiKeyEnv: 123
models:
  default: { provider: main, model: "" }
`;
    const shown = issuesOf(text).map((issue) => formatConfigIssue(issue, FILE));
    expect(shown).toEqual(
      expect.arrayContaining([
        "storyloom.config.yaml:4:5  providers.main.baseURL: Must be an http:// or https:// URL.",
        "storyloom.config.yaml:5:5  providers.main.api: Must be one of: responses, chat, auto.",
        "storyloom.config.yaml:6:5  providers.main.maxConcurrent: Must be at least 1.",
        "storyloom.config.yaml:7:5  providers.main.apiKeyEnv: Expected text.",
        "storyloom.config.yaml:9:30  models.default.model: Must not be empty.",
      ]),
    );
  });

  it("rejects a provider that is not defined", () => {
    const text = `${minimal}  routes:\n    writer: { provider: nowhere }\n`;
    const [issue] = issuesOf(text);
    expect(issue).toMatchObject({ path: ["models", "routes", "writer", "provider"], line: 9 });
    expect(formatConfigIssue(issue!, FILE)).toContain('Provider "nowhere" is not defined');
  });

  it("rejects invalid language tags but accepts auto", () => {
    const [issue] = issuesOf(`ui:\n  locale: not_a_tag!\n${minimal}`);
    expect(formatConfigIssue(issue!, FILE)).toContain('"not_a_tag!" is not a valid language tag');
    expect(parseConfig(`ui:\n  locale: zh-Hans\n${minimal}`, FILE).ok).toBe(true);
  });

  it("rejects invalid environment variable names", () => {
    const text = minimal.replace("MAIN_KEY", "MY-KEY");
    const [issue] = issuesOf(text);
    expect(issue).toMatchObject({
      path: ["providers", "main", "apiKeyEnv"],
      messageKey: "config.error.invalidEnvName",
    });
  });

  it("reports YAML syntax errors with a line number", () => {
    const [issue] = issuesOf("providers:\n  main: [unclosed\n");
    expect(issue?.messageKey).toBe("config.error.yamlSyntax");
    expect(issue?.line).toBeTypeOf("number");
  });

  it("treats an empty file as a config with nothing set", () => {
    const issues = issuesOf("");
    expect(issues.map((issue) => issue.path)).toEqual([["providers"], ["models"]]);
  });
});

describe("peekUiLocale", () => {
  it("reads ui.locale even when the rest is invalid", () => {
    expect(peekUiLocale("ui:\n  locale: ja\nmodels: 3\n")).toBe("ja");
    expect(peekUiLocale("ui: {}\n")).toBeUndefined();
    expect(peekUiLocale(": : :")).toBeUndefined();
  });
});
