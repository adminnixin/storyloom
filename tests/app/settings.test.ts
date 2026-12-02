import { readFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  addRecent,
  createProject,
  loadRecent,
  openProject,
  uiMessages,
} from "../../src/app/project.ts";
import {
  changeSettings,
  checkProvider,
  fetchModels,
  readSettings,
  setProviderKey,
  type SettingsView,
} from "../../src/app/settings.ts";
import { makeTempDir, useEnglish } from "../helpers.ts";
import { fakeFetch, TEST_KEY } from "../llm/helpers.ts";

beforeAll(useEnglish);

function value<T>(result: { ok: true; value: T } | { ok: false; error: string[] }): T {
  if (!result.ok) throw new Error(result.error.join("\n"));
  return result.value;
}

async function project() {
  const root = (await createProject(await makeTempDir())).root;
  return root;
}

describe("the settings view", () => {
  it("lists providers, routes with their agents, choices and presets", async () => {
    const root = await project();
    const view = value(await readSettings(root));
    expect(view.providers.map((p) => [p.name, p.key, p.usedBy])).toEqual([
      ["openai", "missing", ["models.default"]],
      ["local", "notNeeded", []],
    ]);
    expect(view.defaultModel).toEqual({ provider: "openai", model: "<model-name>" });
    const summarizer = view.routes.find((r) => r.route === "summarizer");
    expect(summarizer).toMatchObject({
      agents: ["summarizer", "summarizer-arc"],
      override: false,
      provider: "openai",
    });
    expect(view.routes.map((r) => r.route)).toEqual(
      expect.arrayContaining(["planner", "writer", "auditor", "observer"]),
    );
    expect(view.presets.find((p) => p.id === "ollama")).toMatchObject({ needsKey: false });
  });

  it("applies changes from the window, and rejects malformed ones", async () => {
    const root = await project();
    const bad = await changeSettings(root, { type: "useModel", provider: "x" });
    expect(bad).toEqual({
      ok: false,
      error: ["The app sent a request Storyloom does not understand."],
    });

    let view: SettingsView = value(
      await changeSettings(root, { type: "addProvider", preset: "deepseek", name: "deepseek" }),
    );
    expect(view.providers.at(-1)).toMatchObject({
      name: "deepseek",
      label: "DeepSeek",
      key: "missing",
    });
    view = value(
      await changeSettings(root, {
        type: "useModel",
        provider: "deepseek",
        model: "deepseek-chat",
        route: "writer",
      }),
    );
    expect(view.routes.find((r) => r.route === "writer")).toMatchObject({
      override: true,
      provider: "deepseek",
      model: "deepseek-chat",
    });
    expect(view.choices.find((c) => c.model === "deepseek-chat")?.usedBy).toEqual(["writer"]);

    const inUse = await changeSettings(root, { type: "removeProvider", name: "deepseek" });
    expect(inUse.ok).toBe(false);
    value(await changeSettings(root, { type: "clearRoute", route: "writer" }));
    view = value(
      await changeSettings(root, {
        type: "updateProvider",
        name: "deepseek",
        fields: { label: "My DeepSeek", api: "auto" },
      }),
    );
    expect(view.providers.at(-1)).toMatchObject({ label: "My DeepSeek", api: "auto" });
  });

  it("saves a key to .env and only ever reports whether it is set", async () => {
    const root = await project();
    const view = value(await setProviderKey(root, "openai", `  ${TEST_KEY}  `));
    expect(view.providers[0]?.key).toBe("set");
    expect(JSON.stringify(view)).not.toContain(TEST_KEY);
    expect(await readFile(path.join(root, ".env"), "utf8")).toContain(`OPENAI_API_KEY=${TEST_KEY}`);
    expect((await setProviderKey(root, "local", "x")).ok).toBe(false);
    expect((await setProviderKey(root, "openai", "a\nb")).ok).toBe(false);
  });

  it("fetches models and checks a provider, with errors in plain words", async () => {
    const root = await project();
    const noKey = await fetchModels(root, "openai");
    expect(noKey).toEqual({
      ok: false,
      error: [
        "Provider openai needs an API key in OPENAI_API_KEY. Save it with: storyloom provider key openai",
      ],
    });
    const { fetch } = fakeFetch([
      { json: { object: "list", data: [{ id: "m1", object: "model" }] } },
    ]);
    expect(value(await fetchModels(root, "local", { fetch }))).toEqual([
      { id: "m1", ownedBy: null },
    ]);

    expect(await checkProvider(root, "local", null)).toEqual({
      ok: false,
      error: ["Pick or add a model for this provider first; the check needs one to talk to."],
    });
    const down = fakeFetch(Array.from({ length: 10 }, () => ({ networkError: true as const })));
    const failed = await checkProvider(root, "local", "m1", { fetch: down.fetch });
    expect(failed.ok).toBe(false);
  });
});

describe("projects in the app", () => {
  it("opens a project from any folder inside it, and remembers recent ones", async () => {
    const root = await project();
    expect((await openProject(path.join(root, "books")))?.root).toBe(root);
    expect(await openProject(await makeTempDir())).toBeNull();

    const file = path.join(await makeTempDir(), "recent.json");
    expect(await loadRecent(file)).toEqual([]);
    await addRecent(file, "/a");
    await addRecent(file, "/b");
    expect(await addRecent(file, "/a")).toEqual(["/a", "/b"]);
  });

  it("gives the window its strings with English filling the gaps", async () => {
    const { messages } = await uiMessages(null);
    expect(messages["app.error.badRequest"]).toBeDefined();
  });
});
