import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { packageRoot } from "../../src/io/paths.ts";
import { makeTempDir } from "../helpers.ts";
import type { AppRunUI } from "../../src/app/books.ts";
import type { AskPanelEvent, RunEvent } from "../../desktop/src/shared/api.ts";

const CHANNELS = {
  askSend: "storyloom:ask:send",
  current: "storyloom:project:current",
  openPath: "storyloom:project:openPath",
  create: "storyloom:project:create",
  saveDraft: "storyloom:books:saveDraft",
};

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  userData: "",
  ask: {
    ui: null as { confirm(question: string): Promise<boolean> } | null,
    write: null as ((id: string, note: string | null) => Promise<unknown>) | null,
    finish: null as (() => void) | null,
  },
  write: vi.fn((_root: string, _id: string, _options: unknown, _ui: unknown) =>
    Promise.resolve({ ok: true, value: { chapter: 1, status: "committed", message: "saved" } }),
  ),
  pickFolder: vi.fn(() => Promise.resolve({ canceled: true, filePaths: [] })),
}));

vi.mock("../../desktop/node_modules/electron/index.js", () => ({
  app: {
    getPath: () => harness.userData,
    setName: vi.fn(),
    whenReady: () => Promise.resolve(),
    on: vi.fn(),
  },
  BrowserWindow: class {
    webContents = {
      send: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
      once: vi.fn(),
    };
    once = vi.fn();
    on = vi.fn();
    loadFile = vi.fn();
  },
  dialog: { showOpenDialog: harness.pickFolder },
  ipcMain: {
    handle: (channel: string, callback: (event: unknown, ...args: unknown[]) => unknown) =>
      harness.handlers.set(channel, callback),
  },
  shell: { openExternal: vi.fn() },
}));

vi.mock("../../src/app/project.ts", () => ({
  openProject: (root: string) => Promise.resolve({ root, name: root }),
  addRecent: () => Promise.resolve(),
  loadRecent: () => Promise.resolve([]),
  createProject: (root: string) => Promise.resolve({ root, name: root }),
  uiMessages: () => Promise.resolve({ locale: "en", messages: {} }),
}));

vi.mock("../../src/app/books.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  writeNextChapter: harness.write,
}));

vi.mock("../../src/app/ask.ts", () => ({
  startAskSession: (_root: string, ui: typeof harness.ask.ui, write: typeof harness.ask.write) => {
    harness.ask.ui = ui;
    harness.ask.write = write;
    return Promise.resolve({ ok: true, value: {} });
  },
  askQuestion: async () => {
    await new Promise<void>((resolve) => {
      harness.ask.finish = resolve;
    });
    await harness.ask.write?.("shared-book", null);
    return { ok: true, value: { text: "done", stopped: false } };
  },
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

it("pins Ask writes to their original project and refuses project switches while Ask is active", async () => {
  harness.userData = await makeTempDir();
  vi.stubEnv("STORYLOOM_PROJECT", path.join(harness.userData, "project-a"));
  const mainModule = "../../desktop/src/main/main.ts";
  await import(mainModule);
  const invoke = async (channel: string, ...args: unknown[]) =>
    await harness.handlers.get(channel)?.(
      {
        senderFrame: {
          url: pathToFileURL(path.join(packageRoot, "desktop/src/renderer/index.html")).href,
        },
      },
      ...args,
    );
  await vi.waitFor(() => expect(harness.handlers.has(CHANNELS.askSend)).toBe(true));
  await vi.waitFor(async () =>
    expect(await invoke(CHANNELS.current)).toMatchObject({ root: process.env.STORYLOOM_PROJECT }),
  );
  const pending = invoke(CHANNELS.askSend, "Write the next chapter");
  await vi.waitFor(() => expect(harness.ask.finish).not.toBeNull());
  const projectB = path.join(harness.userData, "project-b");
  expect(await invoke(CHANNELS.openPath, projectB)).toMatchObject({ ok: false });
  expect(await invoke(CHANNELS.create)).toMatchObject({ ok: false });
  expect(harness.pickFolder).not.toHaveBeenCalled();
  const confirm = harness.ask.ui!.confirm("Confirm this operation?");
  const askSnapshot = (await invoke("storyloom:ask:snapshot")) as AskPanelEvent[];
  const request = askSnapshot.find((event) => event.type === "confirm");
  expect(request).toMatchObject({ type: "confirm", question: "Confirm this operation?" });
  if (request?.type !== "confirm") throw new Error("missing confirmation");
  await invoke("storyloom:ask:confirm", true, "stale-request");
  expect(((await invoke("storyloom:ask:snapshot")) as AskPanelEvent[]).at(-1)?.type).toBe(
    "confirm",
  );
  await invoke("storyloom:ask:confirm", false, request.requestId);
  expect(await confirm).toBe(false);
  harness.ask.finish!();
  await pending;
  expect(harness.write).toHaveBeenCalledTimes(1);
  expect(harness.write.mock.calls[0]?.[0]).toBe(process.env.STORYLOOM_PROJECT);
  const oldWrite = harness.ask.write!;
  expect(await invoke(CHANNELS.openPath, projectB)).toMatchObject({ ok: true });
  expect(await oldWrite("shared-book", null)).toMatchObject({ status: "failed" });
  expect(harness.write).toHaveBeenCalledTimes(1);
  expect(
    await invoke(CHANNELS.saveDraft, process.env.STORYLOOM_PROJECT, "shared-book", {
      chapter: 1,
      text: "old project edit",
      expectedVersion: null,
    }),
  ).toMatchObject({ ok: false });

  harness.write.mockImplementationOnce(async (_root, _id, _options, input) => {
    const ui = input as AppRunUI;
    const decision = await ui.gate(
      {
        chapter: 1,
        length: null,
        issues: [],
        counts: { blocking: 0, major: 0, minor: 0 },
        changes: [],
        problems: [],
        warnings: [],
        usage: { input: 0, output: 0 },
        diff: null,
        draftFile: "draft-1.md",
        draftHash: "version-1",
        canAccept: true,
        steps: [],
      },
      "original",
    );
    expect(decision.action).toBe("edit");
    const edited = await ui.edit({ file: "draft-1.md", text: "original" });
    expect(edited).toEqual({ text: "author edit" });
    return { ok: true, value: { chapter: 1, status: "committed", message: "saved" } };
  });
  const run = invoke("storyloom:run:start", "shared-book", { note: null, restart: false });
  const snapshot = async () => (await invoke("storyloom:run:snapshot")) as RunEvent[];
  await vi.waitFor(async () => expect((await snapshot()).at(-1)?.type).toBe("gate"));
  const gate = (await snapshot()).at(-1)!;
  expect(gate.task).toMatchObject({ root: projectB, bookId: "shared-book" });
  await invoke("storyloom:run:decide", { action: "pause" }, "old-task");
  expect((await snapshot()).at(-1)?.type).toBe("gate");
  await invoke("storyloom:run:decide", { action: "edit" }, gate.requestId);
  await vi.waitFor(async () => expect((await snapshot()).at(-1)?.type).toBe("edit"));
  const editing = (await snapshot()).at(-1)!;
  expect(editing.requestId).not.toBe(gate.requestId);
  await invoke("storyloom:run:edited", "stale", gate.requestId);
  expect((await snapshot()).at(-1)?.type).toBe("edit");
  await invoke("storyloom:run:edited", "author edit", editing.requestId);
  expect(await run).toMatchObject({ ok: true });
  expect((await snapshot()).at(-1)).toMatchObject({ type: "finished", result: { ok: true } });
});
