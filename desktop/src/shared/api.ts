/**
 * What the window may ask the main process, as `window.storyloom`. Only plain data crosses
 * this line; all the logic lives in the Storyloom core (`src/app/`).
 */
import type { LanguageView, UiLanguage } from "storyloom/dist/app/language.js";
import type { ProjectInfo } from "storyloom/dist/app/project.js";
import type {
  AppResult,
  CheckView,
  SettingsChange,
  SettingsView,
} from "storyloom/dist/app/settings.js";
import type {
  BookDetail,
  BookSummary,
  ChapterSummary,
  DraftView,
  TextDocument,
  SaveDocument,
  SaveDraft,
  SavedDocument,
  ImportPreviewView,
  NewBookInput,
  NewBookResult,
  ProgressLine,
  StyleView,
  WriteOptions,
  WriteResult,
} from "storyloom/dist/app/books.js";
import type { ListedModel } from "storyloom/dist/llm/client.js";
import type { AskAnswer, AskEvent } from "storyloom/dist/app/ask.js";
import type { ExportFormat, ExportResult } from "storyloom/dist/book/export.js";
import type { GateDecision, GateView } from "storyloom/dist/pipeline/gate.js";

export type { AppResult, CheckView, ListedModel, ProjectInfo, SettingsChange, SettingsView };
export type { ExportFormat, ExportResult };
export type { AskAnswer, AskEvent };

/** What the Ask agent tells the window while it works. */
export type AskPanelEvent = (
  | { type: "event"; event: AskEvent }
  /** A destructive tool waits for the author's yes (answer with ask.confirm). */
  | { type: "confirm"; question: string; requestId?: string }
  | { type: "confirmed" }
  | { type: "started"; question: string }
  | { type: "finished"; result: AppResult<AskAnswer> }
) & { sequence?: number };

/** A manuscript picked for import, split but not imported yet. */
export interface ImportPick extends ImportPreviewView {
  source: string;
}
export type { LanguageView, UiLanguage };
export type {
  BookDetail,
  BookSummary,
  ChapterSummary,
  DraftView,
  GateDecision,
  ImportPreviewView,
  GateView,
  NewBookInput,
  NewBookResult,
  ProgressLine,
  StyleView,
  WriteOptions,
  WriteResult,
};

/** What a running chapter tells the window. */
export type RunEvent =
  /** A run began (also one the Ask agent started) or ended. */
  (
    | { type: "started" }
    | { type: "finished"; result?: AppResult<WriteResult> }
    | { type: "waiting-cleared" }
    | { type: "progress"; line: ProgressLine }
    | { type: "gate"; view: GateView; draft: string }
    | { type: "edit"; file: string; text: string }
  ) & {
    task?: { id: string; root: string; bookId: string };
    requestId?: string;
    sequence?: number;
  };
export type { ModelChoice, ModelRef } from "storyloom/dist/config/manage.js";
export type { ProviderView, RouteView, PresetView } from "storyloom/dist/app/settings.js";

export interface UiStrings {
  locale: string;
  messages: Readonly<Record<string, string>>;
}

export interface StoryloomApi {
  app: {
    /** The UI strings for the current project's language. */
    strings(): Promise<UiStrings>;
    /** The language menu: the author's choice and every language there is a file for. */
    languages(): Promise<LanguageView>;
    /** Switches the app language ("auto" follows the system) and returns the new strings. */
    setLanguage(choice: string): Promise<AppResult<UiStrings>>;
    /** Opens an https link in the system browser. */
    openExternal(url: string): Promise<void>;
  };
  project: {
    current(): Promise<ProjectInfo | null>;
    recent(): Promise<string[]>;
    /** Lets the author pick a folder; resolves null when cancelled. */
    open(): Promise<AppResult<ProjectInfo> | null>;
    openPath(root: string): Promise<AppResult<ProjectInfo>>;
    /** Lets the author pick a folder to make a new project in. */
    create(): Promise<AppResult<ProjectInfo> | null>;
  };
  settings: {
    read(): Promise<AppResult<SettingsView>>;
    change(change: SettingsChange): Promise<AppResult<SettingsView>>;
    setKey(provider: string, key: string): Promise<AppResult<SettingsView>>;
    fetchModels(provider: string): Promise<AppResult<ListedModel[]>>;
    check(provider: string, model: string | null): Promise<AppResult<CheckView>>;
  };
  books: {
    list(): Promise<AppResult<BookSummary[]>>;
    read(id: string): Promise<AppResult<BookDetail>>;
    chapter(id: string, chapter: number): Promise<AppResult<string>>;
    bible(id: string, file: string): Promise<AppResult<TextDocument>>;
    saveBible(
      root: string,
      id: string,
      file: string,
      input: SaveDocument,
    ): Promise<AppResult<SavedDocument>>;
    create(input: NewBookInput): Promise<AppResult<NewBookResult>>;
    /** Copilot mode: the author's draft of the next chapter. */
    draft(id: string): Promise<AppResult<DraftView>>;
    saveDraft(root: string, id: string, input: SaveDraft): Promise<AppResult<SavedDocument>>;
    /** Lets the author pick a sample of their writing; resolves null when cancelled. */
    analyzeStyle(id: string): Promise<AppResult<StyleView> | null>;
    /** Asks where to save, then exports; resolves null when cancelled. */
    exportBook(id: string, format: ExportFormat): Promise<AppResult<ExportResult> | null>;
    /** Lets the author pick a manuscript and shows how it splits; null when cancelled. */
    importPick(id: string): Promise<AppResult<ImportPick> | null>;
    /** Splits the picked manuscript again with another pattern ("" or null: chapters.yaml). */
    importResplit(id: string, split: string | null): Promise<AppResult<ImportPick>>;
  };
  ask: {
    snapshot(): Promise<AskPanelEvent[]>;
    /** Asks the agent; the conversation continues until reset. */
    send(question: string): Promise<AppResult<AskAnswer>>;
    onEvent(listener: (event: AskPanelEvent) => void): () => void;
    confirm(yes: boolean, requestId?: string): Promise<void>;
    /** Starts a new conversation. */
    reset(): Promise<void>;
  };
  run: {
    snapshot(): Promise<RunEvent[]>;
    /** Writes the next chapter; resolves when the run stops (committed, paused, failed). */
    start(id: string, options: WriteOptions): Promise<AppResult<WriteResult>>;
    /** Listens to the running chapter; returns a function that stops listening. */
    onEvent(listener: (event: RunEvent) => void): () => void;
    /**
     * Imports the picked manuscript (or continues a stopped import); progress arrives through
     * onEvent like a chapter run.
     */
    importRun(id: string, split: string | null): Promise<AppResult<WriteResult>>;
    /** Answers the review gate. */
    decide(decision: GateDecision, requestId?: string): Promise<void>;
    /** Answers an edit request: the new text, or null to keep the draft as it was. */
    edited(text: string | null, requestId?: string): Promise<void>;
  };
}

/** IPC channel names, one per method above. */
export const CHANNELS = {
  strings: "storyloom:app:strings",
  languages: "storyloom:app:languages",
  setLanguage: "storyloom:app:setLanguage",
  openExternal: "storyloom:app:openExternal",
  current: "storyloom:project:current",
  recent: "storyloom:project:recent",
  open: "storyloom:project:open",
  openPath: "storyloom:project:openPath",
  create: "storyloom:project:create",
  read: "storyloom:settings:read",
  change: "storyloom:settings:change",
  setKey: "storyloom:settings:setKey",
  fetchModels: "storyloom:settings:fetchModels",
  check: "storyloom:settings:check",
  books: "storyloom:books:list",
  book: "storyloom:books:read",
  chapter: "storyloom:books:chapter",
  bible: "storyloom:books:bible",
  saveBible: "storyloom:books:saveBible",
  newBook: "storyloom:books:create",
  draft: "storyloom:books:draft",
  saveDraft: "storyloom:books:saveDraft",
  analyzeStyle: "storyloom:books:analyzeStyle",
  exportBook: "storyloom:books:export",
  importPick: "storyloom:books:importPick",
  importResplit: "storyloom:books:importResplit",
  importRun: "storyloom:run:import",
  runStart: "storyloom:run:start",
  askSend: "storyloom:ask:send",
  askEvent: "storyloom:ask:event",
  askConfirm: "storyloom:ask:confirm",
  askReset: "storyloom:ask:reset",
  runEvent: "storyloom:run:event",
  runDecide: "storyloom:run:decide",
  runEdited: "storyloom:run:edited",
  runSnapshot: "storyloom:run:snapshot",
  askSnapshot: "storyloom:ask:snapshot",
} as const;
