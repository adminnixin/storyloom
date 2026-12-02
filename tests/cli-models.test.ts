import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { packageRoot } from "../src/io/paths.ts";
import { makeTempDir } from "./helpers.ts";

const entry = path.join(packageRoot, "src", "cli", "index.ts");
const KEY = "sk-local-test-key-0123456789";

/** Runs the real CLI in a child process; `input` is piped to its stdin. */
function storyloom(args: string[], cwd: string, input = "") {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, [entry, ...args], {
      cwd,
      env: { ...process.env, LANG: "en_US.UTF-8", LC_ALL: "", OPENAI_API_KEY: "", DEMO_KEY: "" },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += String(chunk)));
    child.stderr.on("data", (chunk) => (stderr += String(chunk)));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.stdin.end(input);
  });
}

/** A local stand-in for a provider: GET /v1/models, and it checks the key. */
let server: Server;
let baseURL = "";
const seen: string[] = [];
beforeAll(async () => {
  server = createServer((request, response) => {
    seen.push(`${request.method} ${request.url} ${request.headers.authorization ?? ""}`);
    response.setHeader("content-type", "application/json");
    if (request.headers.authorization !== `Bearer ${KEY}`) {
      response.statusCode = 401;
      response.end(JSON.stringify({ error: { message: "bad key" } }));
      return;
    }
    response.end(
      JSON.stringify({
        object: "list",
        data: [
          { id: "story-large", object: "model" },
          { id: "story-small", object: "model" },
        ],
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

async function project() {
  const dir = await makeTempDir();
  expect((await storyloom(["init"], dir)).code).toBe(0);
  return dir;
}

describe("storyloom provider and models", { timeout: 60_000 }, () => {
  it("adds a provider, saves its key, fetches and switches models", async () => {
    const dir = await project();
    const presets = await storyloom(["provider", "list", "--presets"], dir);
    expect(presets.stdout).toContain("deepseek: DeepSeek — https://api.deepseek.com");

    const added = await storyloom(
      [
        "provider",
        "add",
        "custom",
        "--name",
        "demo",
        "--base-url",
        baseURL,
        "--key-env",
        "DEMO_KEY",
      ],
      dir,
    );
    expect(added.code).toBe(0);
    expect(added.stdout).toContain("Added provider demo");
    expect(added.stdout).toContain("storyloom provider key demo");

    const noKey = await storyloom(["models", "fetch", "demo"], dir);
    expect(noKey.code).toBe(1);
    expect(noKey.stderr).toContain("needs an API key in DEMO_KEY");

    const saved = await storyloom(["provider", "key", "demo"], dir, `${KEY}\n`);
    expect(saved.code).toBe(0);
    expect(saved.stdout).not.toContain(KEY);
    expect(await readFile(path.join(dir, ".env"), "utf8")).toContain(`DEMO_KEY=${KEY}`);
    expect(await readFile(path.join(dir, "storyloom.config.yaml"), "utf8")).not.toContain(KEY);

    const fetched = await storyloom(["models", "fetch", "demo", "--add", "story-large"], dir);
    expect(fetched.stderr).toBe("");
    expect(fetched.code).toBe(0);
    expect(fetched.stdout).toContain("demo offers 2 models");
    expect(fetched.stdout).toContain("✓ story-large");
    expect(seen.at(-1)).toBe(`GET /v1/models Bearer ${KEY}`);

    expect((await storyloom(["models", "use", "demo/story-large"], dir)).code).toBe(0);
    const routed = await storyloom(
      ["models", "use", "demo/story-small", "--agent", "auditor"],
      dir,
    );
    expect(routed.stdout).toContain("Route auditor now uses demo/story-small.");

    const list: unknown = JSON.parse((await storyloom(["models", "list", "--json"], dir)).stdout);
    expect(list).toMatchObject({
      ok: true,
      default: { provider: "demo", model: "story-large" },
      routes: [{ route: "auditor", provider: "demo", model: "story-small" }],
    });

    const providers = JSON.parse((await storyloom(["provider", "list", "--json"], dir)).stdout) as {
      providers: { name: string }[];
    };
    expect(providers.providers.find((p) => p.name === "demo")).toMatchObject({
      key: "set",
      models: ["story-large", "story-small"],
    });

    const inUse = await storyloom(["provider", "remove", "demo", "--yes"], dir);
    expect(inUse.code).toBe(1);
    expect(inUse.stderr).toContain("is still used by models.default, models.routes.auditor");
  });

  it("explains bad input without changing the config", async () => {
    const dir = await project();
    const before = await readFile(path.join(dir, "storyloom.config.yaml"), "utf8");
    expect((await storyloom(["models", "use", "no-slash"], dir)).stderr).toContain(
      "Write it as provider/model",
    );
    expect((await storyloom(["provider", "add", "nope"], dir)).stderr).toContain(
      'There is no preset "nope"',
    );
    expect((await storyloom(["provider", "disable", "openai"], dir)).stderr).toContain(
      "is still used by models.default",
    );
    const cancelled = await storyloom(["provider", "remove", "local"], dir);
    expect(cancelled.stderr).toContain("Nothing was removed.");
    expect(await readFile(path.join(dir, "storyloom.config.yaml"), "utf8")).toBe(before);
  });
});
