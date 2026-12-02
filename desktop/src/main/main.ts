/**
 * Storyloom Studio's main process. It owns the window and answers the window's requests by
 * calling the Storyloom core. There is no app logic here beyond that.
 */
import { writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from "electron";
import {
  analyzeBookStyle,
  exportBookFile,
  importIntoBook,
  listBookSummaries,
  previewBookImport,
  newBook,
  readBibleFile,
  readBook,
  readChapter,
  readDraft,
  saveBibleFile,
  saveDraft,
  writeNextChapter,
  type AppRunUI,
} from "storyloom/dist/app/books.js";
import { askQuestion, startAskSession, type AskUI } from "storyloom/dist/app/ask.js";
import type { AskSession } from "storyloom/dist/ask/session.js";
import {
  isLanguageChoice,
  languageView,
  loadPreferences,
  savePreferences,
  uiLocaleDirs,
  uiLocaleFor,
  type AppPreferences,
} from "storyloom/dist/app/language.js";
import {
  addRecent,
  createProject,
  loadRecent,
  openProject,
  uiMessages,
} from "storyloom/dist/app/project.js";
import {
  changeSettings,
  checkProvider,
  fetchModels,
  readSettings,
  setProviderKey,
  type AppResult,
} from "storyloom/dist/app/settings.js";
import { loadI18n, setActiveI18n, t } from "storyloom/dist/i18n/index.js";
import {
  CHANNELS,
  type GateDecision,
  type RunEvent,
  type AskPanelEvent,
  type WriteResult,
  type AskAnswer,
} from "../shared/api.js";
import { EventHistory } from "../shared/event-history.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const rendererFile = path.join(here, "..", "renderer", "index.html");
/** STORYLOOM_SMOKE=<file>: write what the window shows to that file, then quit (checks a build). */
const smoke = process.env.STORYLOOM_SMOKE;
/** During development the window can load the Vite dev server instead. */
const devURL = process.env.STORYLOOM_RENDERER_URL;

let window: BrowserWindow | null = null;
let root: string | null = null;
/** The app's own settings, such as the language picked in the window. */
let preferences: AppPreferences = { version: 1, uiLocale: "auto" };

/** The chapter being written, and what it waits for from the author. */
let running = false;
let switching = false;
let answerGate: ((decision: GateDecision) => void) | null = null;
let answerEdit: ((text: string | null) => void) | null = null;
const runEvents = new EventHistory<RunEvent>();
const askEvents = new EventHistory<AskPanelEvent>();
let runRequest: string | null = null;
let confirmRequest: string | null = null;

const recentFile = () => path.join(app.getPath("userData"), "recent-projects.json");
const preferencesFile = () => path.join(app.getPath("userData"), "preferences.json");

/** Core messages (errors, …) follow the window's language. */
async function loadCoreStrings(): Promise<void> {
  setActiveI18n(await loadI18n(await uiLocaleFor(root, preferences.uiLocale), uiLocaleDirs(root)));
}

async function useProject(next: string | null): Promise<void> {
  root = next;
  askSession = null;
  staged = null;
  runEvents.clear();
  askEvents.clear();
  await loadCoreStrings();
  // A smoke check must not change the recent list the author sees.
  if (next !== null && smoke === undefined) await addRecent(recentFile(), next);
}

const noProject = <T>(): AppResult<T> => ({ ok: false, error: [t("app.error.noProject")] });
const badRequest = <T>(): AppResult<T> => ({ ok: false, error: [t("app.error.badRequest")] });
const isText = (value: unknown): value is string => typeof value === "string";

function send(event: RunEvent): void {
  if (event.type === "started") runEvents.clear();
  const numbered = runEvents.push(event);
  window?.webContents.send(CHANNELS.runEvent, numbered);
}

function sendAsk(event: AskPanelEvent): void {
  const numbered = askEvents.push(event);
  window?.webContents.send(CHANNELS.askEvent, numbered);
}

/** Stops waiting for the author, e.g. when the window closes during a review. */
function releaseRun(): void {
  answerGate?.({ action: "pause" });
  answerEdit?.(null);
  answerGate = null;
  answerEdit = null;
  runRequest = null;
}

/** How a run talks to the window: progress lines, the review gate, hand edits. */
function runUIFor(task: { id: string; root: string; bookId: string }): AppRunUI {
  const emit = (event: RunEvent) => send({ ...event, task });
  return {
    progress: (line) => emit({ type: "progress", line }),
    gate: (view, draft) =>
      new Promise<GateDecision>((resolve) => {
        if (!window) {
          resolve({ action: "pause" });
          return;
        }
        runRequest = randomUUID();
        answerGate = (decision) => {
          if (decision.action === "accept" && decision.draftHash !== view.draftHash) return;
          answerGate = null;
          runRequest = null;
          emit({ type: "waiting-cleared" });
          resolve(decision);
        };
        emit({ type: "gate", view, draft, requestId: runRequest });
      }),
    edit: (draft) =>
      new Promise<{ text: string } | null>((resolve) => {
        if (!window) {
          resolve(null);
          return;
        }
        runRequest = randomUUID();
        answerEdit = (text) => {
          answerEdit = null;
          runRequest = null;
          emit({ type: "waiting-cleared" });
          resolve(text === null ? null : { text });
        };
        emit({ type: "edit", ...draft, requestId: runRequest });
      }),
  };
}

/** One run at a time: writing a chapter or importing a manuscript. */
async function exclusive(
  id: string,
  work: (root: string, ui: AppRunUI) => Promise<AppResult<WriteResult>>,
  projectRoot = root,
  fromAsk = false,
): Promise<AppResult<WriteResult>> {
  if (projectRoot === null) return noProject();
  if (running || switching || (asking && !fromAsk) || root !== projectRoot)
    return { ok: false, error: [t("app.write.busy")] };
  const task = Object.freeze({ id: randomUUID(), root: projectRoot, bookId: id });
  running = true;
  send({ type: "started", task });
  let result: AppResult<WriteResult> | undefined;
  try {
    result = await work(task.root, runUIFor(task));
    return result;
  } catch (error) {
    result = { ok: false, error: [String(error)] };
    return result;
  } finally {
    running = false;
    releaseRun();
    send({ type: "finished", task, ...(result ? { result } : {}) });
  }
}

/** The Ask conversation of the open project, and what it waits for from the author. */
let askSession: AskSession | null = null;
let asking = false;
let answerConfirm: ((yes: boolean) => void) | null = null;

const askUI: AskUI = {
  event: (event) => sendAsk({ type: "event", event }),
  confirm: (question) =>
    new Promise<boolean>((resolve) => {
      if (!window) {
        resolve(false);
        return;
      }
      confirmRequest = randomUUID();
      answerConfirm = (yes) => {
        answerConfirm = null;
        confirmRequest = null;
        sendAsk({ type: "confirmed" });
        resolve(yes);
      };
      sendAsk({ type: "confirm", question, requestId: confirmRequest });
    }),
};

/** A chapter the Ask agent writes runs like any other: progress and review in the window. */
async function writeForAsk(projectRoot: string, id: string, note: string | null) {
  const result = await exclusive(
    id,
    (dir, ui) => writeNextChapter(dir, id, { note, restart: false }, ui),
    projectRoot,
    true,
  );
  return result.ok
    ? { chapter: result.value.chapter, status: result.value.status, message: result.value.message }
    : { status: "failed", message: result.error.join(" ") };
}

async function askFor(question: unknown) {
  if (root === null) return noProject();
  if (!isText(question)) return badRequest();
  if (asking || running || switching) return { ok: false as const, error: [t("app.ask.busy")] };
  const projectRoot = root;
  asking = true;
  sendAsk({ type: "started", question });
  let result: AppResult<AskAnswer> = badRequest();
  try {
    if (askSession === null) {
      const started = await startAskSession(projectRoot, askUI, (id, note) =>
        writeForAsk(projectRoot, id, note),
      );
      if (!started.ok) {
        result = started;
        return result;
      }
      askSession = started.value;
    }
    result = await askQuestion(askSession, question, null);
    return result;
  } catch (error) {
    result = { ok: false, error: [String(error)] };
    return result;
  } finally {
    asking = false;
    answerConfirm?.(false);
    answerConfirm = null;
    sendAsk({ type: "finished", result });
  }
}

async function startRun(id: unknown, options: unknown) {
  if (!isText(id)) return badRequest();
  return exclusive(id, (dir, ui) => writeNextChapter(dir, id, options, ui));
}

/** The manuscript picked for import, kept here until the author confirms it. */
let staged: { root: string; id: string; source: string; text: string } | null = null;

async function pickImport(id: unknown) {
  if (root === null) return noProject();
  if (!isText(id)) return badRequest();
  const projectRoot = root;
  const file = await pickTextPath("app.import.pickTitle");
  if (file === null) return null;
  const text = await readFile(file, "utf8");
  if (root !== projectRoot) return badRequest();
  staged = { root: projectRoot, id, source: file, text };
  const preview = await previewBookImport(projectRoot, id, text, null);
  return preview.ok ? { ok: true as const, value: { ...preview.value, source: file } } : preview;
}

async function resplitImport(id: unknown, split: unknown) {
  if (root === null) return noProject();
  if (
    !isText(id) ||
    (split !== null && !isText(split)) ||
    staged?.id !== id ||
    staged.root !== root
  )
    return badRequest();
  const preview = await previewBookImport(root, id, staged.text, split === "" ? null : split);
  return preview.ok
    ? { ok: true as const, value: { ...preview.value, source: staged.source } }
    : preview;
}

async function runImportFor(id: unknown, split: unknown) {
  if (!isText(id) || (split !== null && !isText(split))) return badRequest();
  // With a staged manuscript the import starts; without one, the stopped import continues.
  const start =
    staged?.id === id && staged.root === root
      ? { ...staged, split: split === "" ? null : split }
      : null;
  staged = null;
  return exclusive(id, (dir, ui) =>
    importIntoBook(
      dir,
      id,
      start ? { source: start.source, text: start.text, split: start.split } : null,
      ui,
    ),
  );
}

async function exportFor(id: unknown, format: unknown) {
  if (root === null) return noProject();
  if (!isText(id) || !isText(format)) return badRequest();
  const projectRoot = root;
  const options = { title: t("app.export.saveTitle"), defaultPath: `${id}.${format}` };
  const picked = window
    ? await dialog.showSaveDialog(window, options)
    : await dialog.showSaveDialog(options);
  if (picked.canceled || picked.filePath === undefined) return null;
  return exportBookFile(projectRoot, id, { format, out: picked.filePath });
}

const GATE_ACTIONS = new Set(["accept", "reject", "edit", "pause"]);

function isDecision(value: unknown): value is GateDecision {
  if (typeof value !== "object" || value === null) return false;
  const decision = value as Record<string, unknown>;
  if (!isText(decision.action) || !GATE_ACTIONS.has(decision.action)) return false;
  return (
    decision.action !== "reject" ||
    (isText(decision.from) && (decision.note === null || isText(decision.note)))
  );
}

/** Only our own page may call in. */
function trusted(event: IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url ?? "";
  if (devURL !== undefined && url.startsWith(devURL)) return true;
  return (
    url === pathToFileURL(rendererFile).href ||
    url.startsWith(`${pathToFileURL(rendererFile).href}#`)
  );
}

function handle(channel: string, fn: (...args: unknown[]) => unknown): void {
  ipcMain.handle(channel, (event, ...args: unknown[]) => {
    if (!trusted(event)) throw new Error("untrusted sender");
    return fn(...args);
  });
}

async function pickFolder(titleKey: string): Promise<string | null> {
  const options = { title: t(titleKey), properties: ["openDirectory", "createDirectory"] as const };
  const picked = window
    ? await dialog.showOpenDialog(window, { ...options, properties: [...options.properties] })
    : await dialog.showOpenDialog({ ...options, properties: [...options.properties] });
  return picked.canceled ? null : (picked.filePaths[0] ?? null);
}

/** Lets the author pick a text file; its path, or null when cancelled. */
async function pickTextPath(titleKey: string): Promise<string | null> {
  const options = {
    title: t(titleKey),
    properties: ["openFile"] as "openFile"[],
    filters: [{ name: "Text", extensions: ["txt", "md", "markdown"] }],
  };
  const picked = window
    ? await dialog.showOpenDialog(window, options)
    : await dialog.showOpenDialog(options);
  return picked.canceled ? null : (picked.filePaths[0] ?? null);
}

/** Lets the author pick a text file; its text, or null when cancelled. */
async function pickTextFile(titleKey: string): Promise<string | null> {
  const file = await pickTextPath(titleKey);
  return file === null ? null : readFile(file, "utf8");
}

async function openAt(dir: string) {
  if (running || asking || switching) return { ok: false as const, error: [t("app.write.busy")] };
  switching = true;
  try {
    const project = await openProject(dir);
    if (!project) return { ok: false as const, error: [t("app.project.notAProject", { dir })] };
    await useProject(project.root);
    return { ok: true as const, value: project };
  } finally {
    switching = false;
  }
}

function registerHandlers(): void {
  handle(CHANNELS.runSnapshot, () => runEvents.snapshot());
  handle(CHANNELS.askSnapshot, () => askEvents.snapshot());
  handle(CHANNELS.strings, () => uiMessages(root, preferences.uiLocale));
  handle(CHANNELS.languages, () => languageView(root, preferences.uiLocale));
  handle(CHANNELS.setLanguage, async (choice) => {
    const { languages } = await languageView(root, preferences.uiLocale);
    if (!isText(choice) || !isLanguageChoice(choice, languages))
      return { ok: false, error: [t("app.error.badLanguage", { tag: String(choice) })] };
    preferences = { ...preferences, uiLocale: choice };
    if (smoke === undefined) await savePreferences(preferencesFile(), preferences);
    await loadCoreStrings();
    return { ok: true, value: await uiMessages(root, choice) };
  });
  handle(CHANNELS.openExternal, async (url) => {
    if (typeof url === "string" && /^https:\/\/[^\s]+$/u.test(url)) await shell.openExternal(url);
  });

  handle(CHANNELS.current, async () => (root === null ? null : openProject(root)));
  handle(CHANNELS.recent, () => loadRecent(recentFile()));
  handle(CHANNELS.open, async () => {
    const dir = await pickFolder("app.project.openTitle");
    return dir === null ? null : openAt(dir);
  });
  handle(CHANNELS.openPath, async (dir) =>
    typeof dir === "string" ? openAt(dir) : { ok: false, error: [t("app.error.badRequest")] },
  );
  handle(CHANNELS.create, async () => {
    if (running || asking || switching) return { ok: false, error: [t("app.write.busy")] };
    switching = true;
    try {
      const dir = await pickFolder("app.project.createTitle");
      if (dir === null) return null;
      const project = await createProject(dir);
      await useProject(project.root);
      return { ok: true, value: project };
    } finally {
      switching = false;
    }
  });

  handle(CHANNELS.read, async () => (root === null ? noProject() : readSettings(root)));
  handle(CHANNELS.change, async (change) =>
    root === null ? noProject() : changeSettings(root, change),
  );
  handle(CHANNELS.setKey, async (provider, key) =>
    root === null ? noProject() : setProviderKey(root, provider, key),
  );
  handle(CHANNELS.fetchModels, async (provider) =>
    root === null ? noProject() : fetchModels(root, provider),
  );
  handle(CHANNELS.check, async (provider, model) =>
    root === null ? noProject() : checkProvider(root, provider, model),
  );

  handle(CHANNELS.books, async () => (root === null ? noProject() : listBookSummaries(root)));
  handle(CHANNELS.book, async (id) =>
    root === null ? noProject() : isText(id) ? readBook(root, id) : badRequest(),
  );
  handle(CHANNELS.chapter, async (id, chapter) =>
    root === null
      ? noProject()
      : isText(id) && typeof chapter === "number" && Number.isInteger(chapter)
        ? readChapter(root, id, chapter)
        : badRequest(),
  );
  handle(CHANNELS.bible, async (id, file) =>
    root === null
      ? noProject()
      : isText(id) && isText(file)
        ? readBibleFile(root, id, file)
        : badRequest(),
  );
  handle(CHANNELS.saveBible, async (expectedRoot, id, file, input) =>
    root === null
      ? noProject()
      : expectedRoot === root && isText(id) && isText(file)
        ? saveBibleFile(root, id, file, input)
        : badRequest(),
  );
  handle(CHANNELS.newBook, async (input) => (root === null ? noProject() : newBook(root, input)));
  handle(CHANNELS.draft, async (id) =>
    root === null ? noProject() : isText(id) ? readDraft(root, id) : badRequest(),
  );
  handle(CHANNELS.saveDraft, async (expectedRoot, id, input) =>
    root === null
      ? noProject()
      : expectedRoot === root && isText(id)
        ? saveDraft(root, id, input)
        : badRequest(),
  );
  handle(CHANNELS.analyzeStyle, async (id) => {
    if (root === null) return noProject();
    if (!isText(id)) return badRequest();
    const projectRoot = root;
    const sample = await pickTextFile("app.style.pickTitle");
    return sample === null ? null : analyzeBookStyle(projectRoot, id, sample);
  });
  handle(CHANNELS.runStart, startRun);
  handle(CHANNELS.askSend, askFor);
  handle(CHANNELS.askConfirm, (yes, requestId) => {
    if (typeof requestId !== "string" || requestId !== confirmRequest) return;
    const answer = answerConfirm;
    answerConfirm = null;
    answer?.(yes === true);
  });
  handle(CHANNELS.askReset, () => {
    if (!asking) {
      askSession = null;
      askEvents.clear();
    }
  });
  handle(CHANNELS.exportBook, exportFor);
  handle(CHANNELS.importPick, pickImport);
  handle(CHANNELS.importResplit, resplitImport);
  handle(CHANNELS.importRun, runImportFor);
  handle(CHANNELS.runDecide, (decision, requestId) => {
    if (typeof requestId !== "string" || requestId !== runRequest) return;
    if (!isDecision(decision)) return;
    const answer = answerGate;
    answer?.(decision);
  });
  handle(CHANNELS.runEdited, (text, requestId) => {
    if (typeof requestId !== "string" || requestId !== runRequest) return;
    const answer = answerEdit;
    answerEdit = null;
    answer?.(isText(text) ? text : null);
  });
}

function createWindow(): void {
  window = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: "Storyloom",
    show: false,
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  window.once("ready-to-show", () => window?.show());
  // Links open in the system browser; the window itself never navigates away.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (devURL === undefined || !url.startsWith(devURL)) event.preventDefault();
  });
  window.webContents.on("will-prevent-unload", (event) => {
    if (!window) return;
    const response = dialog.showMessageBoxSync(window, {
      type: "warning",
      message: t("app.edit.leave"),
      buttons: [t("app.common.cancel"), t("app.edit.discard")],
      defaultId: 0,
      cancelId: 0,
    });
    if (response === 1) event.preventDefault();
  });
  window.on("closed", () => {
    window = null;
    answerConfirm?.(false);
    answerConfirm = null;
    releaseRun();
  });
  if (smoke !== undefined)
    window.webContents.once("did-finish-load", () =>
      setTimeout(() => {
        void window?.webContents
          .executeJavaScript('[typeof window.storyloom, document.body.innerText].join(" | ")')
          .then((text: unknown) => {
            writeFileSync(smoke, String(text));
            app.quit();
          });
      }, 2000),
    );
  if (devURL !== undefined) void window.loadURL(devURL);
  else void window.loadFile(rendererFile);
}

async function start(): Promise<void> {
  registerHandlers();
  preferences = await loadPreferences(preferencesFile());
  // Reopen the last project, if it still is one (STORYLOOM_PROJECT picks one instead).
  const last = process.env.STORYLOOM_PROJECT ?? (await loadRecent(recentFile()))[0];
  if (last !== undefined && (await openProject(last)) !== null) await useProject(last);
  else await useProject(null);
  createWindow();
}

app.setName("Storyloom");
// Not a top-level await: Electron fires "ready" only after the main module has finished.
void app.whenReady().then(start);

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
