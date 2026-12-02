import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { initProject } from "../../src/cli/init.ts";
import { loadProjectEnv, saveProjectEnvValue, setEnvLine } from "../../src/config/env.ts";
import { loadConfig } from "../../src/config/load.ts";
import {
  addModels,
  addProvider,
  clearRoute,
  editProjectConfig,
  modelChoices,
  parseModelRef,
  removeModels,
  removeProvider,
  setProviderEnabled,
  updateProvider,
  useModel,
} from "../../src/config/manage.ts";
import { loadPresets } from "../../src/config/presets.ts";
import { CONFIG_FILE_NAME } from "../../src/io/paths.ts";
import { fetchProviderModels } from "../../src/llm/catalog.ts";
import { LLMError } from "../../src/llm/errors.ts";
import { makeTempDir, useEnglish } from "../helpers.ts";
import { fakeFetch, TEST_KEY } from "../llm/helpers.ts";

beforeAll(useEnglish);

async function project() {
  const root = await makeTempDir();
  await initProject(root);
  const presets = await loadPresets(root);
  if (!presets.ok) throw new Error("presets");
  const preset = (id: string) => {
    const found = presets.presets.find((p) => p.id === id);
    if (!found) throw new Error(id);
    return found;
  };
  const read = () => readFile(path.join(root, CONFIG_FILE_NAME), "utf8");
  return { root, preset, read };
}

describe("presets", () => {
  it("ships presets without model names, and a project file wins", async () => {
    const shipped = await loadPresets();
    expect(shipped.ok).toBe(true);
    if (!shipped.ok) return;
    const ids = shipped.presets.map((p) => p.id);
    expect(ids).toEqual(expect.arrayContaining(["openai", "deepseek", "ollama", "custom"]));
    expect(shipped.presets.find((p) => p.id === "ollama")?.apiKeyEnv).toBeNull();

    const root = await makeTempDir();
    await writeFile(
      path.join(root, "providers.yaml"),
      "presets:\n  mine: { label: Mine, baseURL: http://localhost:9/v1, api: chat }\n",
    );
    const own = await loadPresets(root);
    expect(own.ok && own.presets.map((p) => p.id)).toEqual(["mine"]);

    await writeFile(path.join(root, "providers.yaml"), "presets:\n  bad: { label: x }\n");
    const broken = await loadPresets(root);
    expect(broken.ok).toBe(false);
  });
});

describe("model ids", () => {
  it("splits provider and model at the first slash", () => {
    expect(parseModelRef("openrouter/vendor/model:free")).toEqual({
      provider: "openrouter",
      model: "vendor/model:free",
    });
    expect(parseModelRef("nomodel")).toBeUndefined();
    expect(parseModelRef("/x")).toBeUndefined();
    expect(parseModelRef("x/")).toBeUndefined();
  });
});

describe("managing providers and models", () => {
  it("adds a provider from a preset, saves models and switches the default", async () => {
    const { root, preset, read } = await project();
    const before = await read();

    const added = await editProjectConfig(root, addProvider(preset("deepseek"), "deepseek"));
    expect(added.ok).toBe(true);
    const after = (await read()).split("\n");
    expect(before.split("\n").filter((line) => !after.includes(line))).toEqual([]);

    await editProjectConfig(
      root,
      addModels("deepseek", ["deepseek-chat", "deepseek-reasoner", "deepseek-chat"]),
    );
    const used = await editProjectConfig(
      root,
      useModel({ provider: "deepseek", model: "deepseek-chat" }),
    );
    expect(used.ok).toBe(true);
    const routed = await editProjectConfig(
      root,
      useModel({ provider: "local", model: "qwen3:8b" }, "auditor"),
    );
    expect(routed.ok).toBe(true);

    const loaded = await loadConfig(root);
    if (!loaded.ok) throw new Error("config");
    const { config } = loaded;
    expect(config.models.default).toMatchObject({ provider: "deepseek", model: "deepseek-chat" });
    expect(config.models.routes.auditor).toEqual({ provider: "local", model: "qwen3:8b" });
    expect(config.providers.deepseek?.models.map((m) => m.id)).toEqual([
      "deepseek-chat",
      "deepseek-reasoner",
    ]);
    expect(config.providers.local?.models.map((m) => m.id)).toEqual(["qwen3:8b"]);

    const text = await read();
    // The author's comments are still there.
    expect(text).toContain("# the NAME of a variable in .env, never the key itself");
    expect(text).toContain("#   baseURL: https://your-provider.example/v1");

    const choices = modelChoices(config);
    expect(choices.find((c) => c.model === "deepseek-chat")).toMatchObject({
      providerLabel: "DeepSeek",
      usedBy: ["default"],
    });
    expect(choices.find((c) => c.model === "qwen3:8b")?.usedBy).toEqual(["auditor"]);
    // The old default stays in the list only while something uses it.
    expect(choices.some((c) => c.model === "<model-name>")).toBe(false);
  });

  it("refuses changes that would break the config, and writes nothing then", async () => {
    const { root, preset, read } = await project();
    const before = await read();

    const exists = await editProjectConfig(root, addProvider(preset("openai"), "openai"));
    expect(exists).toMatchObject({
      ok: false,
      error: { messageKey: "models.error.providerExists" },
    });
    const inUse = await editProjectConfig(root, removeProvider("openai"));
    expect(inUse).toMatchObject({
      ok: false,
      error: { messageKey: "models.error.providerInUse", vars: { uses: "models.default" } },
    });
    const off = await editProjectConfig(root, setProviderEnabled("openai", false));
    expect(off).toMatchObject({ ok: false, error: { messageKey: "models.error.providerInUse" } });
    const badUrl = await editProjectConfig(root, updateProvider("local", { baseURL: "not a url" }));
    expect(badUrl.ok).toBe(false);
    expect("issues" in badUrl && badUrl.issues[0]?.path).toEqual(["providers", "local", "baseURL"]);
    expect(await read()).toBe(before);

    const disabled = await editProjectConfig(root, setProviderEnabled("local", false));
    expect(disabled.ok).toBe(true);
    const useOff = await editProjectConfig(root, useModel({ provider: "local", model: "m" }));
    expect(useOff).toMatchObject({
      ok: false,
      error: { messageKey: "models.error.providerDisabled" },
    });
    await editProjectConfig(root, setProviderEnabled("local", true));
    const removed = await editProjectConfig(root, removeProvider("local"));
    expect(removed.ok && Object.keys(removed.config.providers)).toEqual(["openai"]);
  });

  it("removes models and routes", async () => {
    const { root } = await project();
    await editProjectConfig(root, useModel({ provider: "local", model: "a" }, "writer"));
    await editProjectConfig(root, addModels("local", ["b"]));
    const fewer = await editProjectConfig(root, removeModels("local", ["a"]));
    expect(fewer.ok && fewer.config.providers.local?.models).toEqual([{ id: "b" }]);
    const cleared = await editProjectConfig(root, clearRoute("writer"));
    expect(cleared.ok && cleared.config.models.routes).toEqual({});
  });
});

describe(".env", () => {
  it("sets, replaces and removes one variable and keeps the rest", () => {
    const text = "# keys\nOPENAI_API_KEY=old\nOTHER=1\n";
    expect(setEnvLine(text, "OPENAI_API_KEY", "sk-new")).toBe(
      "# keys\nOPENAI_API_KEY=sk-new\nOTHER=1\n",
    );
    expect(setEnvLine(text, "NEW_KEY", "a b")).toBe(`${text}NEW_KEY="a b"\n`);
    expect(setEnvLine(text, "OTHER", "")).toBe("# keys\nOPENAI_API_KEY=old\n");
    expect(setEnvLine("", "K", "v")).toBe("K=v\n");
    expect(setEnvLine("A=1\r\n", "B", "2")).toBe("A=1\r\nB=2\r\n");
    expect(() => setEnvLine("", "K", "a\nb")).toThrow();
  });

  it("saves a key that loadProjectEnv then reads", async () => {
    const root = await makeTempDir();
    await saveProjectEnvValue(root, "DEEPSEEK_API_KEY", 'sk-"quoted"');
    expect((await loadProjectEnv(root, {})).DEEPSEEK_API_KEY).toBe('sk-"quoted"');
    // A real variable wins, unless it is empty.
    expect((await loadProjectEnv(root, { DEEPSEEK_API_KEY: "sk-ci" })).DEEPSEEK_API_KEY).toBe(
      "sk-ci",
    );
    expect((await loadProjectEnv(root, { DEEPSEEK_API_KEY: "" })).DEEPSEEK_API_KEY).toBe(
      'sk-"quoted"',
    );
  });
});

describe("fetching a provider's models", () => {
  it("lists models sorted, with the key sent and never shown", async () => {
    const { root } = await project();
    await editProjectConfig(root, (editor) => {
      editor.set(["providers", "openai", "baseURL"], "https://api.example.test/v1");
      return undefined;
    });
    const loaded = await loadConfig(root);
    if (!loaded.ok) throw new Error("config");
    const { fetch, requests } = fakeFetch([
      {
        json: {
          object: "list",
          data: [
            { id: "model-10", object: "model", owned_by: "x" },
            { id: "model-9", object: "model" },
          ],
        },
      },
    ]);
    const models = await fetchProviderModels(
      loaded.config,
      { OPENAI_API_KEY: TEST_KEY },
      "openai",
      {
        fetch,
      },
    );
    expect(models).toEqual([
      { id: "model-9", ownedBy: null },
      { id: "model-10", ownedBy: "x" },
    ]);
    expect(requests[0]).toMatchObject({ url: "https://api.example.test/v1/models", method: "GET" });
    expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${TEST_KEY}`);

    await expect(fetchProviderModels(loaded.config, {}, "openai", { fetch })).rejects.toMatchObject(
      {
        kind: "missing_key",
      },
    );
    const failing = fakeFetch([
      { status: 401, json: { error: { message: `bad key ${TEST_KEY}` } } },
    ]);
    const error = await fetchProviderModels(loaded.config, { OPENAI_API_KEY: TEST_KEY }, "openai", {
      fetch: failing.fetch,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LLMError);
    expect((error as LLMError).message).not.toContain(TEST_KEY);
  });
});
