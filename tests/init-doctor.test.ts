import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { runDoctor } from "../src/cli/doctor.ts";
import { initProject } from "../src/cli/init.ts";
import { makeTempDir, useEnglish } from "./helpers.ts";

beforeAll(useEnglish);

const offline = { env: {}, probe: false };

describe("initProject", () => {
  it("creates a project with config, pipeline, prompts, .env, .gitignore and folders", async () => {
    const dir = path.join(await makeTempDir(), "my-writing");
    const report = await initProject(dir);

    expect(report.dir).toBe(dir);
    expect(report.created).toEqual(
      expect.arrayContaining([
        ".env",
        ".gitignore",
        "pipeline.yaml",
        "storyloom.config.yaml",
        path.join("prompts", "llm.yaml"),
        `books${path.sep}`,
      ]),
    );
    expect(report.skipped).toEqual([]);
    expect(await readFile(path.join(dir, ".gitignore"), "utf8")).toMatch(/^\.env$/mu);
    expect((await stat(path.join(dir, "plugins"))).isDirectory()).toBe(true);
  });

  it("keeps the author's files when run again", async () => {
    const dir = await makeTempDir();
    await initProject(dir);
    await writeFile(path.join(dir, "pipeline.yaml"), "steps: []\n");

    const again = await initProject(dir);
    expect(again.created).toEqual([]);
    expect(again.skipped).toContain("pipeline.yaml");
    expect(await readFile(path.join(dir, "pipeline.yaml"), "utf8")).toBe("steps: []\n");
  });
});

describe("runDoctor", () => {
  it("validates a fresh project and reports the missing key", async () => {
    const dir = await makeTempDir();
    await initProject(dir);
    const report = await runDoctor(dir, offline);

    expect(report.ok).toBe(true);
    if (!report.ok) return;
    expect(report.providers).toEqual([
      {
        name: "openai",
        baseURL: "https://api.openai.com/v1",
        api: "responses",
        apiKeyEnv: "OPENAI_API_KEY",
        key: "missing",
        model: "<model-name>",
        probe: { status: "skipped", reason: "disabled" },
      },
      {
        name: "local",
        baseURL: "http://localhost:11434/v1",
        api: "chat",
        apiKeyEnv: null,
        key: "notNeeded",
        model: null,
        probe: { status: "skipped", reason: "disabled" },
      },
    ]);
    expect(report.warnings).toBe(1);
  });

  it("finds keys in .env or the real environment, without exposing them", async () => {
    const dir = await makeTempDir();
    await initProject(dir);

    expect(
      await runDoctor(dir, { ...offline, env: { OPENAI_API_KEY: "sk-from-env" } }),
    ).toMatchObject({ warnings: 0 });

    await writeFile(path.join(dir, ".env"), "OPENAI_API_KEY=sk-from-file\n");
    const report = await runDoctor(dir, offline);
    expect(report).toMatchObject({ ok: true, warnings: 0 });
    expect(JSON.stringify(report)).not.toContain("sk-from-file");
  });

  it("skips probes for placeholder model names and counts a warning", async () => {
    const dir = await makeTempDir();
    await initProject(dir);
    const report = await runDoctor(dir, { env: { OPENAI_API_KEY: "sk-test-1234567890" } });
    expect(report).toMatchObject({ ok: true, warnings: 1 });
    if (report.ok)
      expect(report.providers[0]?.probe).toEqual({ status: "skipped", reason: "placeholderModel" });
  });

  it("returns config issues instead of throwing", async () => {
    const dir = await makeTempDir();
    await initProject(dir);
    await writeFile(path.join(dir, "storyloom.config.yaml"), "models: {}\n");
    const report = await runDoctor(dir, offline);
    expect(report.ok).toBe(false);
    if (!report.ok) expect(report.issues.length).toBeGreaterThan(0);
  });
});
