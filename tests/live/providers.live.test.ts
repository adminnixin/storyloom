/**
 * Opt-in smoke test against real providers:
 *   STORYLOOM_LIVE_DIR=path/to/project pnpm test:live
 * Every provider that has a key and a real model name gets a short text call, a streamed
 * call and a JSON call through the full ladder.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { loadLLMPrompts } from "../../src/agents/prompts.ts";
import { isEnvSet, loadProjectEnv } from "../../src/config/env.ts";
import { loadConfig } from "../../src/config/load.ts";
import { createMemoryCapabilityStore } from "../../src/llm/capabilities.ts";
import { createLLMService, resolveRoute } from "../../src/llm/service.ts";

const projectDir = process.env.STORYLOOM_LIVE_DIR;
const loaded = projectDir ? await loadConfig(projectDir) : undefined;

if (!projectDir || !loaded?.ok) {
  describe.skip("live providers (set STORYLOOM_LIVE_DIR to a project folder)", () => {
    it("skipped", () => undefined);
  });
} else {
  const { config } = loaded;
  const env = await loadProjectEnv(projectDir);
  const prompts = await loadLLMPrompts(projectDir);

  const targets = Object.entries(config.providers).flatMap(([name, provider]) => {
    if (provider.apiKeyEnv !== null && !isEnvSet(env, provider.apiKeyEnv)) return [];
    const routeKey = [
      ...(config.models.default.provider === name ? ["default"] : []),
      ...Object.keys(config.models.routes).filter(
        (key) => resolveRoute(config, key).providerName === name,
      ),
    ][0];
    if (routeKey === undefined) return [];
    const model = resolveRoute(config, routeKey).model;
    return /^<[^>]*>$/u.test(model) ? [] : [{ name, routeKey }];
  });

  describe.each(targets)("live: $name", ({ routeKey }) => {
    const llm = createLLMService({ config, env, prompts, store: createMemoryCapabilityStore() });
    const call = { agent: "live-test", route: routeKey, maxOutputTokens: 512 };

    it("answers a plain request", async () => {
      const result = await llm.complete({
        ...call,
        messages: [{ role: "user", content: "Reply with the single word OK." }],
      });
      expect(result.text.length).toBeGreaterThan(0);
    });

    it("streams", async () => {
      const pieces: string[] = [];
      const result = await llm.complete({
        ...call,
        stream: true,
        onDelta: (text) => pieces.push(text),
        messages: [{ role: "user", content: "Count from 1 to 5, separated by spaces." }],
      });
      expect(result.text).toMatch(/1.*5/su);
    });

    it("returns validated JSON", async () => {
      const schema = z.strictObject({ name: z.string(), age: z.number() });
      const { value } = await llm.completeJson(
        {
          ...call,
          maxOutputTokens: 2048,
          messages: [{ role: "user", content: "Invent a character with a name and an age." }],
        },
        schema,
      );
      expect(typeof value.name).toBe("string");
    });
  });
}
