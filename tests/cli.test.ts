import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { packageRoot } from "../src/io/paths.ts";
import { makeTempDir } from "./helpers.ts";

const run = promisify(execFile);
const entry = path.join(packageRoot, "src", "cli", "index.ts");

/** Runs the real CLI in a child process, the way a user would. */
async function storyloom(args: string[], cwd: string, lang = "en_US.UTF-8") {
  try {
    const { stdout, stderr } = await run(process.execPath, [entry, ...args], {
      cwd,
      env: { ...process.env, LANG: lang, LC_ALL: "", OPENAI_API_KEY: "" },
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string };
    return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr };
  }
}

describe("storyloom CLI", () => {
  it("runs init then doctor with --json", async () => {
    const dir = await makeTempDir();
    const init = await storyloom(["init", "book-project", "--json"], dir);
    expect(init.code).toBe(0);
    expect(JSON.parse(init.stdout)).toMatchObject({ ok: true, command: "init" });

    const doctor = await storyloom(["doctor", "--json"], path.join(dir, "book-project"));
    expect(doctor.code).toBe(0);
    expect(JSON.parse(doctor.stdout)).toMatchObject({ ok: true, command: "doctor", warnings: 1 });
  });

  it("speaks the UI language from the environment", async () => {
    const dir = await makeTempDir();
    const result = await storyloom(["init"], dir, "ja_JP.UTF-8");
    expect(result.stdout).toContain("Storyloom プロジェクトの準備ができました");
  });

  it("explains how to start when there is no project", async () => {
    const result = await storyloom(["doctor"], await makeTempDir());
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Run "storyloom init" first.');
  });

  it("shows a localized message for an unknown option", async () => {
    const result = await storyloom(["--nope"], await makeTempDir(), "es_ES.UTF-8");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Opción desconocida: --nope");
  });
});
