import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { runDoctor } from "../../src/cli/doctor.ts";
import { initProject } from "../../src/cli/init.ts";
import { capabilityCacheKey } from "../../src/llm/capabilities.ts";
import { probeProvider } from "../../src/llm/probe.ts";
import { makeTempDir, useEnglish } from "../helpers.ts";
import {
  apiError,
  chatText,
  chatToolCall,
  defaultPrompts,
  fakeFetch,
  fixture,
  harness,
  responsesText,
  responsesToolCall,
  TEST_KEY,
  testConfig,
  type CapturedRequest,
  type FakeReply,
} from "./helpers.ts";

beforeAll(useEnglish);

const responsesStream = (await fixture("responses/stream-text.json")) as unknown[];
const chatStream = (await fixture("chat/stream-text.json")) as unknown[];

function times<T>(count: number, value: T): T[] {
  return Array.from({ length: count }, () => value);
}

/** Accepts everything: JSON for plain calls, a tool call when given tools, a text stream. */
const acceptAll =
  (api: "responses" | "chat") =>
  (request: CapturedRequest): FakeReply =>
    request.body.stream === true
      ? { sse: api === "responses" ? responsesStream : chatStream, api }
      : request.body.tools !== undefined
        ? api === "responses"
          ? responsesToolCall("report", { ok: true })
          : chatToolCall("report", { ok: true })
        : api === "responses"
          ? responsesText('{"ok": true}')
          : chatText('{"ok": true}');

async function probe(
  config: ReturnType<typeof testConfig>,
  replies: Parameters<typeof harness>[0],
) {
  const h = await harness(replies, config);
  const provider = config.providers.test!;
  const report = await probeProvider(
    h.clientFor("test", "test-model"),
    provider,
    await defaultPrompts(),
    h.store,
  );
  return { ...h, report };
}

describe("probeProvider", () => {
  it("finds everything on a full Responses API provider and caches it", async () => {
    const { report, requests, store, clientFor } = await probe(
      testConfig(),
      times(7, acceptAll("responses")),
    );

    expect(report.api).toBe("responses");
    expect(report.results.map((result) => [result.name, result.value])).toEqual([
      ["text", true],
      ["store", true],
      ["temperature", true],
      ["reasoningEffort", true],
      ["jsonSchema", true],
      ["jsonObject", true],
      ["tools", true],
      ["streaming", true],
    ]);
    expect(requests.map((request) => request.body.store)).toEqual(Array(7).fill(false));
    expect(requests[1]?.body.temperature).toBe(0);
    expect(requests[2]?.body.reasoning).toEqual({ effort: "low" });
    expect(requests[3]?.body.text).toMatchObject({ format: { type: "json_schema", strict: true } });
    expect(requests[4]?.body.text).toEqual({ format: { type: "json_object" } });
    expect(requests[5]?.body.tools).toEqual([
      expect.objectContaining({ type: "function", name: "report", strict: true }),
    ]);
    expect(requests[6]?.body.stream).toBe(true);
    expect(store.get(clientFor("test", "test-model").cacheKey(report.api))).toMatchObject({
      api: "responses",
      model: "test-model",
      capabilities: {
        store: true,
        temperature: true,
        jsonSchema: true,
        tools: true,
        streaming: true,
      },
    });
  });

  it("learns the limits of a picky Chat server", async () => {
    const refuse = (message: string) => apiError(400, message);
    const { report, requests, store, clientFor } = await probe(testConfig({ api: "chat" }), [
      refuse("Unsupported parameter: 'max_completion_tokens'"),
      chatText("OK"),
      refuse("Unsupported parameter: 'temperature'"),
      refuse("Unrecognized request argument supplied: reasoning_effort"),
      refuse("Unrecognized request argument supplied: store"),
      chatText("Sure! ok is true."),
      chatText('{"ok": true}'),
      refuse("tools are not supported by this model"),
      refuse("stream_options is not supported"),
      { sse: chatStream, api: "chat" },
    ]);

    expect(report.results.map((result) => [result.name, result.value])).toEqual([
      ["text", true],
      ["maxTokensParam", "max_tokens"],
      ["temperature", false],
      ["reasoningEffort", false],
      ["store", false],
      ["jsonSchema", false],
      ["jsonObject", true],
      ["tools", false],
      ["streaming", true],
      ["streamUsage", false],
    ]);
    expect(requests[1]?.body).toHaveProperty("max_tokens", 256);
    expect(requests[9]?.body).not.toHaveProperty("stream_options");
    expect(store.get(clientFor("test", "test-model").cacheKey(report.api))?.capabilities).toEqual({
      maxTokensParam: "max_tokens",
      temperature: false,
      reasoningEffort: false,
      store: false,
      jsonSchema: false,
      jsonObject: true,
      tools: false,
      streaming: true,
      streamUsage: false,
    });
  });

  it("picks Chat for api: auto when /responses is missing", async () => {
    const { report, requests } = await probe(testConfig({ api: "auto" }), [
      apiError(404, "Not Found"),
      ...times(10, acceptAll("chat")),
    ]);
    expect(report.api).toBe("chat");
    expect(new URL(requests[1]?.url ?? "").pathname).toBe("/v1/chat/completions");
  });

  it("stops at the first real error", async () => {
    await expect(
      probe(testConfig(), [apiError(401, "Incorrect API key provided")]),
    ).rejects.toMatchObject({ kind: "auth" });
  });
});

describe("storyloom doctor with probes", () => {
  const config = `
providers:
  test:
    baseURL: https://llm.test/v1
    apiKeyEnv: TEST_KEY
    api: responses
models:
  default: { provider: test, model: test-model }
`;

  it("probes, saves the cache file and reports each feature", async () => {
    const dir = await makeTempDir();
    await initProject(dir);
    await writeFile(path.join(dir, "storyloom.config.yaml"), config);
    const { fetch } = fakeFetch(times(7, acceptAll("responses")));
    const started: string[] = [];

    const report = await runDoctor(dir, {
      env: { TEST_KEY },
      fetch,
      onProbeStart: (name, model) => started.push(`${name}/${model}`),
    });

    expect(started).toEqual(["test/test-model"]);
    expect(report).toMatchObject({
      ok: true,
      warnings: 0,
      cacheFile: path.join(dir, ".storyloom", "capabilities.json"),
    });
    if (!report.ok) return;
    expect(report.providers[0]?.probe).toMatchObject({ status: "ok", api: "responses" });
    const cache = JSON.parse(
      await readFile(path.join(dir, ".storyloom", "capabilities.json"), "utf8"),
    ) as unknown;
    expect(cache).toMatchObject({
      version: 2,
      providers: {
        [capabilityCacheKey("test", testConfig().providers.test!, "test-model", "responses")]: {
          api: "responses",
          model: "test-model",
        },
      },
    });
    expect(JSON.stringify(cache)).not.toContain(TEST_KEY);
  });

  it("reports a provider that cannot be reached as a warning", async () => {
    const dir = await makeTempDir();
    await initProject(dir);
    await writeFile(path.join(dir, "storyloom.config.yaml"), config);
    const { fetch } = fakeFetch([{ networkError: true }]);

    const report = await runDoctor(dir, { env: { TEST_KEY }, fetch });
    expect(report).toMatchObject({ ok: true, warnings: 1 });
    if (report.ok)
      expect(report.providers[0]?.probe).toMatchObject({
        status: "failed",
        error: { kind: "network" },
      });
  });
});
