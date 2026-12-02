/**
 * Runs in the window before the page, in a sandbox. It exposes `window.storyloom` and nothing
 * else: the page never gets Node, the file system or Electron itself.
 *
 * A sandboxed preload can only load "electron", so the channel names are repeated here
 * (they must match CHANNELS in src/shared/api.ts).
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports -- sandboxed preloads must be CommonJS
import electron = require("electron");
import type { StoryloomApi } from "../shared/api.js";

const { contextBridge, ipcRenderer } = electron;

const call =
  (channel: string) =>
  (...args: unknown[]): Promise<never> =>
    ipcRenderer.invoke(channel, ...args) as Promise<never>;

const api: StoryloomApi = {
  app: {
    strings: call("storyloom:app:strings"),
    languages: call("storyloom:app:languages"),
    setLanguage: call("storyloom:app:setLanguage"),
    openExternal: call("storyloom:app:openExternal"),
  },
  project: {
    current: call("storyloom:project:current"),
    recent: call("storyloom:project:recent"),
    open: call("storyloom:project:open"),
    openPath: call("storyloom:project:openPath"),
    create: call("storyloom:project:create"),
  },
  settings: {
    read: call("storyloom:settings:read"),
    change: call("storyloom:settings:change"),
    setKey: call("storyloom:settings:setKey"),
    fetchModels: call("storyloom:settings:fetchModels"),
    check: call("storyloom:settings:check"),
  },
  books: {
    list: call("storyloom:books:list"),
    read: call("storyloom:books:read"),
    chapter: call("storyloom:books:chapter"),
    bible: call("storyloom:books:bible"),
    saveBible: call("storyloom:books:saveBible"),
    create: call("storyloom:books:create"),
    draft: call("storyloom:books:draft"),
    saveDraft: call("storyloom:books:saveDraft"),
    analyzeStyle: call("storyloom:books:analyzeStyle"),
    exportBook: call("storyloom:books:export"),
    importPick: call("storyloom:books:importPick"),
    importResplit: call("storyloom:books:importResplit"),
  },
  ask: {
    snapshot: call("storyloom:ask:snapshot"),
    send: call("storyloom:ask:send"),
    onEvent(listener) {
      const handler = (_event: unknown, payload: Parameters<typeof listener>[0]) =>
        listener(payload);
      ipcRenderer.on("storyloom:ask:event", handler);
      return () => ipcRenderer.removeListener("storyloom:ask:event", handler);
    },
    confirm: call("storyloom:ask:confirm"),
    reset: call("storyloom:ask:reset"),
  },
  run: {
    snapshot: call("storyloom:run:snapshot"),
    start: call("storyloom:run:start"),
    onEvent(listener) {
      const handler = (_event: unknown, payload: Parameters<typeof listener>[0]) =>
        listener(payload);
      ipcRenderer.on("storyloom:run:event", handler);
      return () => ipcRenderer.removeListener("storyloom:run:event", handler);
    },
    importRun: call("storyloom:run:import"),
    decide: call("storyloom:run:decide"),
    edited: call("storyloom:run:edited"),
  },
};

contextBridge.exposeInMainWorld("storyloom", api);
