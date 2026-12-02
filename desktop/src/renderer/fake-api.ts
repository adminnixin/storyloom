import { EventHistory } from "../shared/event-history";
/* eslint-disable @typescript-eslint/require-await -- a stand-in that answers like the async IPC API */
/**
 * A stand-in for the real API with sample data, used only when the UI runs in a normal
 * browser (`pnpm dev:ui`). It imitates the core's answers closely enough to click through.
 */
import type {
  AppResult,
  AskPanelEvent,
  ModelChoice,
  ProjectInfo,
  ProviderView,
  SettingsChange,
  SettingsView,
  StoryloomApi,
} from "../shared/api";
import { fakeBooks } from "./fake-books";

type FakeProvider = Omit<ProviderView, "usedBy">;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const ok = <T>(value: T): AppResult<T> => ({ ok: true, value });
const fail = <T>(message: string): AppResult<T> => ({ ok: false, error: [message] });

export async function createFakeApi(): Promise<StoryloomApi> {
  const english = (await import("../../../locales/en.json")).default as Record<string, string>;
  // Every shipped locale file, so the language menu can be tried in a plain browser too.
  const files = import.meta.glob<Record<string, string>>("../../../locales/*.json", {
    import: "default",
  });
  const catalogs = new Map<string, () => Promise<Record<string, string>>>(
    Object.entries(files).map(([file, load]) => [file.replace(/^.*\/|\.json$/gu, ""), load]),
  );
  const languages = await Promise.all(
    [...catalogs.keys()].sort().map(async (tag) => ({
      tag,
      name: (await catalogs.get(tag)?.())?.["locale.name"] ?? tag,
    })),
  );
  let language = "auto";
  const system = () =>
    languages.find((l) => l.tag === navigator.language)?.tag ??
    languages.find((l) => l.tag === navigator.language.split("-")[0])?.tag ??
    "en";
  const active = () => (language === "auto" ? system() : language);
  const strings = async () => ({
    locale: active(),
    messages: { ...english, ...(await catalogs.get(active())?.()) },
  });
  const project: ProjectInfo = {
    root: "C:\\Users\\me\\Writing\\demo",
    name: "demo",
    books: ["harbor-light"],
  };
  let open: ProjectInfo | null = project;

  const providers: FakeProvider[] = [
    {
      name: "openai",
      label: "OpenAI",
      enabled: true,
      baseURL: "https://api.openai.com/v1",
      api: "responses",
      apiKeyEnv: "OPENAI_API_KEY",
      key: "missing",
      models: [],
    },
    {
      name: "local",
      label: "local",
      enabled: true,
      baseURL: "http://localhost:11434/v1",
      api: "chat",
      apiKeyEnv: null,
      key: "notNeeded",
      models: [{ id: "qwen3:8b", label: null, contextWindow: 32768 }],
    },
  ];
  let defaultModel = { provider: "openai", model: "<model-name>" };
  const routes = new Map<string, { provider: string; model: string }>([
    ["auditor", { provider: "local", model: "qwen3:8b" }],
  ]);
  const agents: Record<string, string[]> = {
    architect: ["architect"],
    planner: ["planner"],
    writer: ["writer"],
    auditor: ["auditor"],
    reviser: ["reviser"],
    observer: ["observer"],
    normalizer: ["normalizer"],
    summarizer: ["summarizer", "summarizer-arc"],
  };
  const presets: SettingsView["presets"] = [
    {
      id: "openai",
      label: "OpenAI",
      baseURL: "https://api.openai.com/v1",
      api: "responses",
      needsKey: true,
      keyURL: "https://platform.openai.com/api-keys",
    },
    {
      id: "deepseek",
      label: "DeepSeek",
      baseURL: "https://api.deepseek.com",
      api: "chat",
      needsKey: true,
      keyURL: "https://platform.deepseek.com/api_keys",
    },
    {
      id: "openrouter",
      label: "OpenRouter",
      baseURL: "https://openrouter.ai/api/v1",
      api: "chat",
      needsKey: true,
      keyURL: "https://openrouter.ai/keys",
    },
    {
      id: "siliconflow",
      label: "SiliconFlow",
      baseURL: "https://api.siliconflow.cn/v1",
      api: "chat",
      needsKey: true,
      keyURL: null,
    },
    {
      id: "ollama",
      label: "Ollama (local)",
      baseURL: "http://localhost:11434/v1",
      api: "chat",
      needsKey: false,
      keyURL: null,
    },
    {
      id: "lmstudio",
      label: "LM Studio (local)",
      baseURL: "http://localhost:1234/v1",
      api: "chat",
      needsKey: false,
      keyURL: null,
    },
    {
      id: "custom",
      label: "Other OpenAI-compatible server",
      baseURL: "https://your-provider.example/v1",
      api: "auto",
      needsKey: true,
      keyURL: null,
    },
  ];

  const uses = (name: string) => [
    ...(defaultModel.provider === name ? ["models.default"] : []),
    ...[...routes].filter(([, r]) => r.provider === name).map(([key]) => `models.routes.${key}`),
  ];

  const view = (): SettingsView => {
    const choices: ModelChoice[] = [];
    const usedBy = (provider: string, model: string) => [
      ...(defaultModel.provider === provider && defaultModel.model === model ? ["default"] : []),
      ...[...routes]
        .filter(([, r]) => r.provider === provider && r.model === model)
        .map(([k]) => k),
    ];
    for (const p of providers)
      if (p.enabled)
        for (const m of p.models)
          choices.push({
            provider: p.name,
            model: m.id,
            providerLabel: p.label,
            label: m.label,
            contextWindow: m.contextWindow,
            usedBy: usedBy(p.name, m.id),
          });
    for (const ref of [defaultModel, ...routes.values()])
      if (!choices.some((c) => c.provider === ref.provider && c.model === ref.model))
        choices.push({
          ...ref,
          providerLabel: providers.find((p) => p.name === ref.provider)?.label ?? ref.provider,
          label: null,
          contextWindow: null,
          usedBy: usedBy(ref.provider, ref.model),
        });
    return {
      root: project.root,
      configFile: `${project.root}\\storyloom.config.yaml`,
      providers: providers.map((p) => ({ ...p, usedBy: uses(p.name) })),
      defaultModel: { ...defaultModel },
      routes: Object.entries(agents).map(([route, list]) => {
        const set = routes.get(route);
        return { route, agents: list, override: set !== undefined, ...(set ?? defaultModel) };
      }),
      choices,
      presets,
    };
  };

  const find = (name: string) => providers.find((p) => p.name === name);
  const addModels = (p: FakeProvider, ids: readonly string[]) => {
    for (const id of ids)
      if (!p.models.some((m) => m.id === id))
        p.models.push({ id, label: null, contextWindow: null });
  };

  const change = (c: SettingsChange): AppResult<SettingsView> => {
    switch (c.type) {
      case "addProvider": {
        const preset = presets.find((p) => p.id === c.preset);
        if (!preset) return fail(`There is no preset "${c.preset}".`);
        if (find(c.name))
          return fail(
            english["models.error.providerExists"]?.replace("{provider}", c.name) ?? "exists",
          );
        providers.push({
          name: c.name,
          label: preset.label,
          enabled: true,
          baseURL: preset.baseURL,
          api: preset.api,
          apiKeyEnv: preset.needsKey ? `${c.name.toUpperCase()}_API_KEY` : null,
          key: preset.needsKey ? "missing" : "notNeeded",
          models: [],
        });
        break;
      }
      case "removeProvider": {
        if (uses(c.name).length > 0)
          return fail(
            (english["models.error.providerInUse"] ?? "")
              .replace("{provider}", c.name)
              .replace("{uses}", uses(c.name).join(", ")),
          );
        providers.splice(
          providers.findIndex((p) => p.name === c.name),
          1,
        );
        break;
      }
      case "enableProvider": {
        const p = find(c.name);
        if (!p) return fail("unknown provider");
        if (!c.enabled && uses(c.name).length > 0)
          return fail(
            (english["models.error.providerInUse"] ?? "")
              .replace("{provider}", c.name)
              .replace("{uses}", uses(c.name).join(", ")),
          );
        p.enabled = c.enabled;
        break;
      }
      case "updateProvider": {
        const p = find(c.name);
        if (!p) return fail("unknown provider");
        if (c.fields.baseURL !== undefined) {
          if (!/^https?:\/\/\S+$/u.test(c.fields.baseURL))
            return fail(english["models.error.wouldBreak"] ?? "invalid");
          p.baseURL = c.fields.baseURL;
        }
        if (c.fields.api !== undefined) p.api = c.fields.api;
        if (c.fields.label !== undefined) p.label = c.fields.label ?? p.name;
        break;
      }
      case "addModels": {
        const p = find(c.provider);
        if (!p) return fail("unknown provider");
        addModels(p, c.ids);
        break;
      }
      case "removeModels": {
        const p = find(c.provider);
        if (!p) return fail("unknown provider");
        p.models = p.models.filter((m) => !c.ids.includes(m.id));
        break;
      }
      case "useModel": {
        const p = find(c.provider);
        if (!p) return fail("unknown provider");
        addModels(p, [c.model]);
        if (c.route === null) defaultModel = { provider: c.provider, model: c.model };
        else routes.set(c.route, { provider: c.provider, model: c.model });
        break;
      }
      case "clearRoute":
        routes.delete(c.route);
        break;
    }
    return ok(view());
  };

  return {
    ...fakeBooks(english),
    ask: fakeAsk(),
    app: {
      strings,
      languages: async () => ({ choice: language, active: active(), system: system(), languages }),
      setLanguage: async (choice) => {
        if (choice !== "auto" && !catalogs.has(choice)) return fail("no such language");
        language = choice;
        return ok(await strings());
      },
      openExternal: async (url) => void window.open(url, "_blank", "noopener"),
    },
    project: {
      current: async () => open,
      recent: async () => [project.root, "C:\\Users\\me\\Writing\\old-novel"],
      open: async () => ok((open = project)),
      openPath: async () => ok((open = project)),
      create: async () => ok((open = project)),
    },
    settings: {
      read: async () => ok(view()),
      change: async (c) => {
        await sleep(120);
        return change(c);
      },
      setKey: async (name, key) => {
        await sleep(120);
        const p = find(name);
        if (!p || p.apiKeyEnv === null) return fail("no key needed");
        p.key = key.trim() === "" ? "missing" : "set";
        return ok(view());
      },
      fetchModels: async (name) => {
        await sleep(500);
        const p = find(name);
        if (!p) return fail("unknown provider");
        if (p.key === "missing")
          return fail(
            (english["cli.models.fetch.noKey"] ?? "")
              .replace(/\{name\}/gu, name)
              .replace("{env}", p.apiKeyEnv ?? ""),
          );
        const ids =
          name === "local"
            ? ["qwen3:8b", "qwen3:32b", "llama3.3:70b", "gemma3:27b"]
            : ["story-large", "story-medium", "story-mini", "story-reasoner"];
        return ok(ids.map((id) => ({ id, ownedBy: null })));
      },
      check: async (name, model) => {
        await sleep(700);
        const p = find(name);
        if (!p) return fail("unknown provider");
        if (p.key === "missing")
          return fail(
            (english["cli.models.fetch.noKey"] ?? "")
              .replace(/\{name\}/gu, name)
              .replace("{env}", p.apiKeyEnv ?? ""),
          );
        const chosen = model ?? p.models[0]?.id;
        if (!chosen) return fail(english["app.check.noModel"] ?? "no model");
        return ok({
          model: chosen,
          api: p.api === "responses" ? "responses" : "chat",
          results: [
            { name: "text", value: true },
            { name: "streaming", value: true },
            { name: "jsonSchema", value: p.api !== "chat" },
            { name: "jsonObject", value: true },
            { name: "temperature", value: true },
          ],
        });
      },
    },
  };
}

/**
 * A pretend Ask agent: it looks at the threads, and for a question about undoing or rolling
 * back it asks for a yes first, like the real one does for destructive tools.
 */
function fakeAsk(): StoryloomApi["ask"] {
  const listeners = new Set<(event: AskPanelEvent) => void>();
  const history = new EventHistory<AskPanelEvent>();
  const emit = (event: AskPanelEvent) => {
    const numbered = history.push(event);
    listeners.forEach((listener) => listener(numbered));
  };
  let answer: ((yes: boolean) => void) | null = null;
  const api: StoryloomApi["ask"] = {
    snapshot: async () => history.snapshot(),
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    confirm: async (yes) => {
      emit({ type: "confirmed" });
      const resolve = answer;
      answer = null;
      resolve?.(yes);
    },
    reset: async () => {
      history.clear();
    },
    send: async (question) => {
      const args = { book: null, part: "threads" };
      emit({ type: "event", event: { type: "tool", tool: "show_state", kind: "read", args } });
      await sleep(400);
      const preview = "# Threads\n\n## Open\n- letter: Who wrote the letter?";
      emit({ type: "event", event: { type: "result", tool: "show_state", ok: true, preview } });
      if (!/undo|roll ?back/iu.test(question))
        return ok({
          text: "One thread is open: who wrote the letter (since chapter 1).",
          stopped: false,
        });
      const rollback = { book: null, chapter: 2 };
      emit({
        type: "event",
        event: { type: "tool", tool: "rollback", kind: "destructive", args: rollback },
      });
      const yes = await new Promise<boolean>((resolve) => {
        answer = resolve;
        emit({
          type: "confirm",
          question:
            "Remove chapters 2–2 of harbor-light and restore the story state from before chapter 2? The chapters move to .trash/.",
        });
      });
      emit(
        yes
          ? {
              type: "event",
              event: { type: "result", tool: "rollback", ok: true, preview: "Rolled back." },
            }
          : { type: "event", event: { type: "declined", tool: "rollback" } },
      );
      return ok({
        text: yes
          ? "Chapter 2 is gone; the book ends at chapter 1 again."
          : "OK, I left chapter 2 as it is.",
        stopped: false,
      });
    },
  };
  const work = api.send.bind(api);
  api.send = async (question) => {
    emit({ type: "started", question });
    const result = await work(question);
    emit({ type: "finished", result });
    return result;
  };
  return api;
}
