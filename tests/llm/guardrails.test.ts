import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { CAPABILITY_TTL_MS, createMemoryCapabilityStore } from "../../src/llm/capabilities.ts";
import { chatText, harness, responsesText, testConfig } from "./helpers.ts";

const call = {
  agent: "writer",
  messages: [{ role: "user" as const, content: "Write a chapter." }],
};

describe("model cache isolation", () => {
  it("isolates models, endpoints, API kinds and request-affecting configuration", async () => {
    const h = await harness([], testConfig({ api: "auto" }));
    const a = h.clientFor("test", "a");
    await h.store.set(a.cacheKey("chat"), {
      api: "chat",
      model: "a",
      probedAt: new Date().toISOString(),
      capabilities: { tools: false, temperature: false },
    });
    await h.store.set(a.cacheKey("auto"), { api: "chat", probedAt: new Date().toISOString() });
    expect(a.knownApi()).toBe("chat");
    expect(a.capabilities("chat").tools).toBe(false);
    expect(a.capabilities("responses").tools).toBe(true);
    const b = h.clientFor("test", "b");
    expect(b.knownApi()).toBeUndefined();
    expect(b.capabilities("chat").temperature).toBe(true);
    for (const override of [
      { baseURL: "https://other.test/v1" },
      { api: "chat" },
      { extraBody: { mode: "new" } },
    ]) {
      const other = await harness([], testConfig({ api: "auto", ...override }), h.store);
      expect(other.clientFor("test", "a").capabilities("chat").tools).toBe(true);
    }
  });

  it("expires learned values and ignores unscoped legacy entries", async () => {
    const store = createMemoryCapabilityStore({
      test: { api: "chat", capabilities: { tools: false } },
    });
    const h = await harness([], testConfig({ api: "auto" }), store);
    const client = h.clientFor("test", "test-model");
    expect(client.knownApi()).toBeUndefined();
    const now = Date.now();
    await store.set(client.cacheKey("auto"), {
      api: "chat",
      probedAt: new Date(now).toISOString(),
    });
    await store.set(client.cacheKey("chat"), {
      api: "chat",
      probedAt: new Date(now).toISOString(),
      capabilities: { tools: false },
    });
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + CAPABILITY_TTL_MS + 1);
    try {
      expect(client.knownApi()).toBeUndefined();
      expect(client.capabilities("chat").tools).toBe(true);
    } finally {
      clock.mockRestore();
    }
  });
});

describe("privacy and final request budget", () => {
  it.each(["responses", "chat"] as const)("keeps privacy authoritative for %s", async (api) => {
    for (const supported of [true, false]) {
      const h = await harness(
        [api === "chat" ? chatText("ok") : responsesText("ok")],
        testConfig({ api, capabilities: { store: supported }, extraBody: { store: true } }),
      );
      await h.llm.complete(call);
      expect(h.requests[0]?.body.store).toBe(supported ? false : undefined);
      expect(h.warnings.some((warning) => warning.vars.key === "store")).toBe(true);
    }
    const config = testConfig({ api, capabilities: { store: true }, extraBody: { store: false } });
    config.privacy.store = true;
    const h = await harness([api === "chat" ? chatText("ok") : responsesText("ok")], config);
    await h.llm.complete(call);
    expect(h.requests[0]?.body.store).toBe(true);
  });

  it.each(["system", "tools", "native", "extraBody", "output"])(
    "rejects an oversized %s before any network call",
    async (part) => {
      const config = testConfig({
        api: "chat",
        extraBody: part === "extraBody" ? { vendorPrompt: "汉".repeat(4000) } : {},
      });
      config.models.contextWindow["test-model"] = 2000;
      config.context.reserveTokens = 100;
      config.context.defaultOutputTokens = 200;
      const h = await harness([], config);
      const request = {
        ...call,
        ...(part === "system" ? { system: "汉".repeat(4000) } : {}),
        ...(part === "tools"
          ? { tools: [{ name: "x", description: "汉".repeat(4000), parameters: {} }] }
          : {}),
        ...(part === "native"
          ? { turns: [{ type: "assistant" as const, content: "汉".repeat(4000), toolCalls: [] }] }
          : {}),
        ...(part === "output" ? { maxOutputTokens: 3000 } : {}),
      };
      await expect(h.llm.complete(request)).rejects.toMatchObject({ kind: "context_limit" });
      expect(h.requests).toHaveLength(0);
    },
  );

  it("checks schema overhead and continuation requests too", async () => {
    const config = testConfig({ api: "chat" });
    config.models.contextWindow["test-model"] = 2000;
    config.context.reserveTokens = 100;
    config.context.defaultOutputTokens = 100;
    const h = await harness([chatText("汉".repeat(3000), "length")], config);
    await expect(h.llm.complete(call)).rejects.toMatchObject({ kind: "context_limit" });
    expect(h.requests).toHaveLength(1);
    const json = await harness([], config);
    await expect(
      json.llm.completeJson(call, z.object({ text: z.string().describe("汉".repeat(3000)) })),
    ).rejects.toMatchObject({ kind: "context_limit" });
    expect(json.requests).toHaveLength(0);
  });

  it("does not accept parseable JSON that is marked truncated", async () => {
    const h = await harness(
      Array.from({ length: 4 }, () => chatText('{"ok":true}', "length")),
      testConfig({ api: "chat" }),
    );
    await expect(h.llm.completeJson(call, z.object({ ok: z.boolean() }))).rejects.toMatchObject({
      kind: "invalid_response",
    });
    expect(h.requests).toHaveLength(4);
  });
});
