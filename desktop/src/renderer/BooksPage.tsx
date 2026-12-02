/** Books: the list, a chapter reader, the bible, and writing the next chapter. */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type {
  AppResult,
  BookDetail,
  BookSummary,
  ExportFormat,
  GateDecision,
  GateView,
  ImportPick,
  NewBookInput,
  ProgressLine,
  StoryloomApi,
  WriteResult,
} from "../shared/api";
import { AskPanel } from "./AskPanel";
import { EditBuffers } from "./edit-buffers";
import { restoreEvents } from "./restore-events";
import { useT } from "./i18n";
import { Icon, Modal } from "./ui";

type Notify = (kind: "ok" | "error", lines: string[]) => void;

type View =
  | { kind: "overview" }
  | { kind: "chapter"; number: number; text: string }
  | { kind: "bible"; bookId: string; file: string }
  /** Copilot mode: the author's draft of the next chapter. */
  | { kind: "draft"; bookId: string; file: string; chapter: number }
  | { kind: "run" };

type EditableView = Extract<View, { kind: "bible" | "draft" }>;
const documentKey = (view: EditableView) => JSON.stringify([view.bookId, view.kind, view.file]);

interface RunState {
  active: boolean;
  lines: ProgressLine[];
  gate: { view: GateView; draft: string; requestId?: string | undefined } | null;
  edit: { file: string; text: string; requestId?: string | undefined } | null;
  result: WriteResult | null;
}

const idleRun: RunState = { active: false, lines: [], gate: null, edit: null, result: null };

export function BooksPage({
  api,
  projectRoot,
  notify,
  onDirtyChange,
}: {
  api: StoryloomApi;
  projectRoot: string;
  notify: Notify;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const t = useT();
  const [books, setBooks] = useState<BookSummary[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<BookDetail | null>(null);
  const [view, setView] = useState<View>({ kind: "overview" });
  const [creating, setCreating] = useState(false);
  const [run, setRun] = useState<RunState>(idleRun);
  const buffers = useRef(new EditBuffers());
  const [, renderBuffers] = useState(0);
  const selection = useRef<string | null>(null);
  const navigation = useRef(0);
  const refreshBuffers = () => renderBuffers((n) => n + 1);
  const dirty = buffers.current.dirty || run.edit !== null;
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  const show = (next: View) => {
    navigation.current++;
    setView(next);
  };
  const selectBook = (id: string) => {
    selection.current = id;
    navigation.current++;
    setView({ kind: "overview" });
    setSelected(id);
  };
  const edit = (document: EditableView, text: string) => {
    buffers.current.edit(documentKey(document), text);
    refreshBuffers();
  };
  const save = async (document: EditableView) => {
    const key = documentKey(document);
    const sent = buffers.current.beginSave(key);
    if (!sent) return;
    refreshBuffers();
    let version: string | undefined;
    try {
      const input = { text: sent.text, expectedVersion: sent.version };
      const result =
        document.kind === "draft"
          ? await api.books.saveDraft(projectRoot, document.bookId, {
              ...input,
              chapter: document.chapter,
            })
          : await api.books.saveBible(projectRoot, document.bookId, document.file, input);
      if (result.ok) {
        version = result.value.version;
        notify("ok", [
          document.kind === "draft"
            ? t("app.books.draftSaved")
            : t("app.books.bibleSaved", { file: document.file }),
        ]);
      } else notify("error", result.error);
    } catch (error) {
      notify("error", [String(error)]);
    } finally {
      buffers.current.finishSave(key, sent, version);
      refreshBuffers();
    }
  };
  const reload = async (document: EditableView) => {
    const key = documentKey(document);
    const current = buffers.current.get(key);
    if (!current || current.saving) return;
    if (current.text !== current.saved && !window.confirm(t("app.edit.reloadConfirm"))) return;
    const result =
      document.kind === "draft"
        ? await api.books.draft(document.bookId)
        : await api.books.bible(document.bookId, document.file);
    if (!result.ok) {
      notify("error", result.error);
      return;
    }
    if (
      document.kind === "draft" &&
      "chapter" in result.value &&
      result.value.chapter !== document.chapter
    ) {
      notify("error", [t("app.edit.conflict")]);
      return;
    }
    buffers.current.open(key, result.value.text, result.value.version, true);
    refreshBuffers();
  };
  const editor =
    view.kind === "bible" || view.kind === "draft"
      ? buffers.current.get(documentKey(view))
      : undefined;

  const loadBooks = useCallback(async () => {
    const result = await api.books.list();
    if (!result.ok) {
      notify("error", result.error);
      setBooks([]);
      return;
    }
    setBooks(result.value);
    setSelected((current) => {
      const next =
        current !== null && result.value.some((b) => b.id === current)
          ? current
          : (result.value[0]?.id ?? null);
      selection.current = next;
      return next;
    });
  }, [api, notify]);

  const loadDetail = useCallback(
    async (id: string) => {
      const result = await api.books.read(id);
      if (result.ok && selection.current === id) setDetail(result.value);
      else if (!result.ok) notify("error", result.error);
    },
    [api, notify],
  );

  useEffect(() => {
    setSelected(null);
    setDetail(null);
    void loadBooks();
  }, [projectRoot, loadBooks]);

  useEffect(() => {
    if (selected === null) return;
    setView((current) => (current.kind === "run" ? current : { kind: "overview" }));
    void loadDetail(selected);
  }, [selected, loadDetail]);

  useEffect(
    () =>
      restoreEvents(
        api.run,
        (event) => {
          if (event.task && event.task.root !== projectRoot) return;
          // A run the Ask agent started shows here like any other.
          if (event.type === "started" || event.type === "gate" || event.type === "edit") {
            if (event.task) selectBook(event.task.bookId);
            show({ kind: "run" });
          }
          if (event.type === "finished") {
            void loadBooks();
            if (event.task) void loadDetail(event.task.bookId);
            if (event.result && !event.result.ok) notify("error", event.result.error);
          }
          setRun((state) => {
            switch (event.type) {
              case "started":
                return state.active ? state : { ...idleRun, active: true };
              case "finished":
                return {
                  ...state,
                  active: false,
                  gate: null,
                  edit: null,
                  result: event.result?.ok ? event.result.value : state.result,
                };
              case "waiting-cleared":
                return { ...state, gate: null, edit: null };
              case "progress":
                return { ...state, active: true, lines: [...state.lines, event.line] };
              case "gate":
                return {
                  ...state,
                  active: true,
                  gate: { view: event.view, draft: event.draft, requestId: event.requestId },
                  edit: null,
                };
              case "edit":
                return {
                  ...state,
                  active: true,
                  edit: { file: event.file, text: event.text, requestId: event.requestId },
                  gate: null,
                };
            }
          });
        },
        (error) => notify("error", [String(error)]),
      ),
    [api, projectRoot, loadBooks, loadDetail, notify],
  );

  const [asking, setAsking] = useState(false);

  const [exporting, setExporting] = useState(false);
  const [importPick, setImportPick] = useState<ImportPick | null>(null);

  /** Runs a chapter (or an import) with live progress in the run panel. */
  const runWith = async (start: (id: string) => Promise<AppResult<WriteResult>>) => {
    if (selected === null || run.active) return;
    if (buffers.current.dirty) {
      notify("error", [t("app.edit.saveFirst")]);
      return;
    }
    setRun({ ...idleRun, active: true });
    setView({ kind: "run" });
    const result = await start(selected);
    if (result.ok) {
      setRun((state) => ({
        ...state,
        active: false,
        gate: null,
        edit: null,
        result: result.value,
      }));
      notify(result.value.status === "failed" ? "error" : "ok", [result.value.message]);
      // Copilot mode: the chapter is the author's to write, so open their draft.
      if (result.value.status === "awaiting-author") await openDraft();
    } else {
      setRun((state) => ({ ...state, active: false, gate: null, edit: null }));
      notify("error", result.error);
    }
    await loadBooks();
    await loadDetail(selected);
  };

  const write = (note: string) =>
    runWith((id) => api.run.start(id, { note: note.trim() || null, restart: false }));

  const pickImport = async () => {
    if (selected === null) return;
    const result = await api.books.importPick(selected);
    if (result === null) return;
    if (result.ok) setImportPick(result.value);
    else notify("error", result.error);
  };

  const decide = (decision: GateDecision) => {
    const bound =
      decision.action === "accept"
        ? { ...decision, draftHash: run.gate?.view.draftHash }
        : decision;
    void api.run.decide(bound, run.gate?.requestId);
  };

  const openChapter = async (number: number) => {
    if (selected === null) return;
    const ticket = ++navigation.current;
    const result = await api.books.chapter(selected, number);
    if (ticket !== navigation.current || selection.current !== selected) return;
    if (result.ok) setView({ kind: "chapter", number, text: result.value });
    else notify("error", result.error);
  };

  const openBible = async (file: string) => {
    if (selected === null) return;
    const ticket = ++navigation.current;
    const result = await api.books.bible(selected, file);
    if (ticket !== navigation.current || selection.current !== selected) return;
    if (result.ok) {
      const next = { kind: "bible" as const, bookId: selected, file };
      buffers.current.open(documentKey(next), result.value.text, result.value.version);
      setView(next);
    } else notify("error", result.error);
  };

  async function openDraft() {
    if (selected === null) return;
    const ticket = ++navigation.current;
    const result = await api.books.draft(selected);
    if (ticket !== navigation.current || selection.current !== selected) return;
    if (result.ok) {
      const { file, chapter, text, version } = result.value;
      const next = { kind: "draft" as const, bookId: selected, file, chapter };
      buffers.current.open(documentKey(next), text, version);
      setView(next);
    } else notify("error", result.error);
  }

  const [analyzing, setAnalyzing] = useState(false);
  const analyzeStyle = async () => {
    if (selected === null || analyzing) return;
    setAnalyzing(true);
    const result = await api.books.analyzeStyle(selected);
    setAnalyzing(false);
    if (result === null) return;
    if (!result.ok) {
      notify("error", result.error);
      return;
    }
    notify("ok", [
      t("app.style.done"),
      ...(result.value.previous ? [t("app.style.previous", { file: result.value.previous })] : []),
    ]);
    await openBible("style.md");
  };

  if (books === null)
    return (
      <p className="muted loading">
        <span className="spinner" /> {t("app.common.loading")}
      </p>
    );

  return (
    <section className={`books-page${asking ? " with-ask" : ""}`}>
      <aside className="book-list">
        <button type="button" className="button primary" onClick={() => setCreating(true)}>
          <Icon name="plus" size={16} /> {t("app.books.new")}
        </button>
        {books.length === 0 ? <p className="muted small">{t("app.books.none")}</p> : null}
        <ul>
          {books.map((book) => (
            <li key={book.id}>
              <button
                type="button"
                aria-current={book.id === selected}
                disabled={run.active}
                onClick={() => selectBook(book.id)}
              >
                <Icon name="book" size={16} />
                <span className="grow">{book.title}</span>
                <span className="chip">{book.chapters}</span>
              </button>
            </li>
          ))}
        </ul>
        {detail && detail.id === selected ? (
          <>
            <h3 className="section-title">{t("app.books.chapters")}</h3>
            {detail.chapterList.length === 0 ? (
              <p className="muted small">{t("app.books.noChapters")}</p>
            ) : (
              <ul className="chapter-list">
                {detail.chapterList.map((chapter) => (
                  <li key={chapter.number}>
                    <button
                      type="button"
                      aria-current={view.kind === "chapter" && view.number === chapter.number}
                      onClick={() => void openChapter(chapter.number)}
                    >
                      <span className="muted small">{chapter.number}</span>
                      <span className="grow">
                        {chapter.title || t("app.books.chapter", { chapter: chapter.number })}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {detail.mode === "copilot" ? (
              <>
                <h3 className="section-title">{t("app.books.draft")}</h3>
                <ul className="chapter-list">
                  <li>
                    <button
                      type="button"
                      aria-current={view.kind === "draft"}
                      onClick={() => void openDraft()}
                    >
                      <span className="muted small">{detail.chapters + 1}</span>
                      <span className="grow">
                        {t("app.books.draftChapter", { chapter: detail.chapters + 1 })}
                      </span>
                    </button>
                  </li>
                </ul>
              </>
            ) : null}
            <h3 className="section-title">{t("app.books.bible")}</h3>
            <ul className="chapter-list">
              {detail.bible.map((file) => (
                <li key={file}>
                  <button
                    type="button"
                    aria-current={view.kind === "bible" && view.file === file}
                    onClick={() => void openBible(file)}
                  >
                    <span className="grow">{file.replace(/\.md$/u, "")}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </aside>

      <div className="book-main">
        {detail === null || detail.id !== selected ? (
          books.length === 0 ? (
            <div className="empty">
              <p>{t("app.books.startHint")}</p>
              <button type="button" className="button primary" onClick={() => setCreating(true)}>
                {t("app.books.new")}
              </button>
            </div>
          ) : null
        ) : (
          <>
            <BookHead
              book={detail}
              running={run.active}
              onWrite={(note) => void write(note)}
              onOverview={() => show({ kind: "overview" })}
              onShowRun={() => show({ kind: "run" })}
              hasRun={run.active || run.result !== null}
              onExport={() => setExporting(true)}
              onImport={() => void pickImport()}
              onContinueImport={() => void runWith((id) => api.run.importRun(id, null))}
              asking={asking}
              onAsk={() => setAsking(!asking)}
            />
            {view.kind === "chapter" ? (
              <article className="reader" lang={detail.language}>
                {view.text}
              </article>
            ) : view.kind === "bible" ? (
              <BibleEditor
                key={view.file}
                file={view.file}
                text={editor!.text}
                saved={editor!.saved}
                saving={editor!.saving}
                language={detail.language}
                onChange={(text) => edit(view, text)}
                onSave={() => save(view)}
                onReload={() => reload(view)}
                actions={
                  view.file === "style.md" ? (
                    <button
                      type="button"
                      className="button"
                      disabled={analyzing || editor!.saving || editor!.text !== editor!.saved}
                      onClick={() => void analyzeStyle()}
                    >
                      {analyzing ? <span className="spinner" /> : <Icon name="sparkle" size={16} />}
                      {analyzing ? t("app.style.running") : t("app.style.analyze")}
                    </button>
                  ) : null
                }
              />
            ) : view.kind === "draft" ? (
              <BibleEditor
                key={`draft-${view.chapter}`}
                file={view.file}
                text={editor!.text}
                saved={editor!.saved}
                saving={editor!.saving}
                language={detail.language}
                hint={t("app.books.draftHint")}
                onChange={(text) => edit(view, text)}
                onSave={() => save(view)}
                onReload={() => reload(view)}
              />
            ) : view.kind === "run" ? (
              <RunPanel
                run={run}
                book={detail}
                onDecide={decide}
                onEdited={(text) => {
                  void api.run.edited(text, run.edit?.requestId);
                }}
              />
            ) : (
              <Overview book={detail} onOpen={(n) => void openChapter(n)} />
            )}
          </>
        )}
      </div>

      <div className="ask-host" hidden={!asking}>
        <AskPanel
          api={api}
          onClose={() => setAsking(false)}
          onAnswered={() => {
            void loadBooks();
            if (selected !== null) void loadDetail(selected);
          }}
        />
      </div>

      {exporting && detail ? (
        <ExportModal
          onClose={() => setExporting(false)}
          onExport={async (format) => {
            const result = await api.books.exportBook(detail.id, format);
            if (result === null) return;
            if (!result.ok) {
              notify("error", result.error);
              return;
            }
            setExporting(false);
            notify("ok", [
              t("cli.export.done", { count: result.value.chapters, file: result.value.file }),
            ]);
          }}
        />
      ) : null}

      {importPick && detail ? (
        <ImportModal
          pick={importPick}
          unit={t(`book.unit.${detail.lengthUnit}`)}
          onClose={() => setImportPick(null)}
          onResplit={async (split) => {
            const result = await api.books.importResplit(detail.id, split);
            if (result.ok) setImportPick(result.value);
            else notify("error", result.error);
          }}
          onImport={(split) => {
            setImportPick(null);
            void runWith((id) => api.run.importRun(id, split));
          }}
        />
      ) : null}

      {creating ? (
        <NewBookModal
          onClose={() => setCreating(false)}
          onCreate={async (input) => {
            const result = await api.books.create(input);
            if (!result.ok) {
              notify("error", result.error);
              return;
            }
            setCreating(false);
            notify("ok", [
              t("app.books.created", { title: result.value.book.title }),
              ...result.value.notes,
            ]);
            await loadBooks();
            selectBook(result.value.book.id);
          }}
        />
      ) : null}
    </section>
  );
}

function BookHead({
  book,
  running,
  hasRun,
  onWrite,
  onOverview,
  onShowRun,
  onExport,
  onImport,
  onContinueImport,
  asking,
  onAsk,
}: {
  book: BookDetail;
  running: boolean;
  hasRun: boolean;
  onWrite: (note: string) => void;
  onOverview: () => void;
  onShowRun: () => void;
  onExport: () => void;
  onImport: () => void;
  onContinueImport: () => void;
  asking: boolean;
  onAsk: () => void;
}) {
  const t = useT();
  const [note, setNote] = useState("");
  const copilot = book.mode === "copilot";
  const next = book.unfinished ?? book.chapters + 1;
  return (
    <header className="book-head">
      <button type="button" className="link" onClick={onOverview}>
        <h1>{book.title}</h1>
      </button>
      <span className="chip">{book.language}</span>
      <span className="chip">{t(`book.mode.${book.mode}`)}</span>
      <span className="grow" />
      {hasRun ? (
        <button type="button" className="button" onClick={onShowRun}>
          {running ? <span className="spinner" /> : null} {t("app.write.progress")}
        </button>
      ) : null}
      <button
        type="button"
        className={`button${asking ? " active" : ""}`}
        aria-pressed={asking}
        onClick={onAsk}
      >
        <Icon name="chat" size={16} /> {t("app.ask.button")}
      </button>
      <button type="button" className="button" disabled={running} onClick={onImport}>
        {t("app.import.button")}
      </button>
      <button
        type="button"
        className="button"
        disabled={running || book.chapters === 0}
        onClick={onExport}
      >
        {t("app.export.button")}
      </button>
      {book.importing ? (
        <button
          type="button"
          className="button primary"
          disabled={running}
          onClick={onContinueImport}
        >
          <Icon name="refresh" size={16} />
          {t("app.import.continue", { first: book.importing.first, last: book.importing.last })}
        </button>
      ) : null}
      <input
        type="text"
        value={note}
        placeholder={t("app.write.notePlaceholder")}
        aria-label={t("app.write.note")}
        onChange={(e) => setNote(e.target.value)}
        disabled={running}
        style={{ width: 220 }}
      />
      <button
        type="button"
        className="button primary"
        disabled={running || book.importing !== null}
        onClick={() => {
          onWrite(note);
          setNote("");
        }}
      >
        <Icon name="sparkle" size={16} />
        {copilot
          ? t("app.write.check", { chapter: next })
          : book.unfinished !== null
            ? t("app.write.resume", { chapter: next })
            : t("app.write.next", { chapter: next })}
      </button>
    </header>
  );
}

function Overview({ book, onOpen }: { book: BookDetail; onOpen: (n: number) => void }) {
  const t = useT();
  const unit = t(`book.unit.${book.lengthUnit}`);
  const total = book.chapterList.reduce((sum, c) => sum + c.length, 0);
  return (
    <div className="page">
      <div className="card">
        <h2>{t("app.books.about")}</h2>
        <p>
          {t("app.books.progress", {
            chapters: book.chapters,
            target: book.target.chapters ?? "—",
            total,
            unit,
          })}
        </p>
        <p className="muted">
          {t("app.books.chapterTarget", {
            min: book.target.chapterLength.min,
            max: book.target.chapterLength.max,
            unit,
          })}
          {book.genre ? ` · ${book.genre}` : ""}
        </p>
        {book.unfinished !== null ? (
          <p className="hint">{t("app.books.unfinished", { chapter: book.unfinished })}</p>
        ) : null}
        <p className="hint">{t("app.books.bibleHint")}</p>
      </div>
      {book.chapterList.length > 0 ? (
        <div className="card">
          <h2>{t("app.books.chapters")}</h2>
          <ul className="chapter-list">
            {book.chapterList.map((chapter) => (
              <li key={chapter.number}>
                <button type="button" onClick={() => onOpen(chapter.number)}>
                  <span className="muted small">{chapter.number}</span>
                  <span className="grow">
                    {chapter.title || t("app.books.chapter", { chapter: chapter.number })}
                  </span>
                  <span className="muted small">
                    {chapter.length} {unit}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function BibleEditor({
  file,
  text,
  saved,
  saving,
  language,
  hint,
  actions,
  onChange,
  onSave,
  onReload,
}: {
  file: string;
  text: string;
  saved: string;
  saving: boolean;
  language: string;
  /** Shown under the title instead of the bible hint. */
  hint?: string;
  /** Extra buttons next to Save. */
  actions?: ReactNode;
  onChange: (text: string) => void;
  onSave: () => Promise<void>;
  onReload: () => Promise<void>;
}) {
  const t = useT();
  const dirty = text !== saved;
  return (
    <div className="page">
      <div className="row">
        <h2 className="grow">{file}</h2>
        {actions}
        <button type="button" className="button" disabled={saving} onClick={() => void onReload()}>
          {t("app.edit.reload")}
        </button>
        <button
          type="button"
          className="button primary"
          disabled={!dirty || saving}
          onClick={() => void onSave()}
        >
          {t("app.common.save")}
        </button>
      </div>
      <p className="hint">{hint ?? t("app.books.bibleEditHint")}</p>
      <textarea
        className="editor"
        lang={language}
        value={text}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === "s") {
            e.preventDefault();
            if (dirty && !saving) void onSave();
          }
        }}
      />
    </div>
  );
}

function RunPanel({
  run,
  book,
  onDecide,
  onEdited,
}: {
  run: RunState;
  book: BookDetail;
  onDecide: (decision: GateDecision) => void;
  onEdited: (text: string | null) => void;
}) {
  const t = useT();
  const steps = run.lines.filter((line) => line.event.type === "start");
  const lastDone = new Set(
    run.lines.flatMap((line) =>
      line.event.type === "done" || line.event.type === "skipped" ? [line.event.step] : [],
    ),
  );
  return (
    <div className="page">
      {run.gate ? (
        <Gate gate={run.gate} book={book} onDecide={onDecide} />
      ) : run.edit ? (
        <DraftEditor draft={run.edit} language={book.language} onDone={onEdited} />
      ) : null}
      <div className="card">
        <h2>
          {run.active ? <span className="spinner" /> : null} {t("app.write.progress")}
        </h2>
        {run.result ? <p>{run.result.message}</p> : null}
        <ul className="progress">
          {steps.map((line, index) => {
            const event = line.event;
            if (event.type !== "start") return null;
            const finished = lastDone.has(event.step) || index < steps.length - 1 || !run.active;
            return (
              <li key={index}>
                {finished ? (
                  <span className="icon-ok">
                    <Icon name="check" size={16} />
                  </span>
                ) : (
                  <span className="spinner" />
                )}
                <span>{line.text}</span>
              </li>
            );
          })}
        </ul>
        <div className="log">
          {run.lines
            .filter((line) => line.event.type !== "start" && line.text !== null)
            .map((line, index) => (
              <div key={index}>{line.text}</div>
            ))}
        </div>
      </div>
    </div>
  );
}

function Gate({
  gate,
  book,
  onDecide,
}: {
  gate: { view: GateView; draft: string };
  book: BookDetail;
  onDecide: (decision: GateDecision) => void;
}) {
  const t = useT();
  const { view, draft } = gate;
  const fallback = view.steps.includes("draft") ? "draft" : (view.steps[0] ?? "draft");
  const [rejecting, setRejecting] = useState(false);
  const [from, setFrom] = useState(fallback);
  const [note, setNote] = useState("");
  const [showDiff, setShowDiff] = useState(false);
  return (
    <>
      <div className="card">
        <h2>{t("gate.title", { chapter: view.chapter })}</h2>
        <div className="chips">
          {view.length ? (
            <span className="chip">
              {t("gate.length", {
                value: view.length.value,
                unit: t(`book.unit.${view.length.unit}`),
                min: view.length.min,
                max: view.length.max,
              })}
            </span>
          ) : null}
          <span className={`chip ${view.counts.blocking > 0 ? "bad" : "good"}`}>
            {t("gate.audit", view.counts)}
          </span>
          <span className="chip">
            {t("gate.usage", { input: view.usage.input, output: view.usage.output })}
          </span>
        </div>
      </div>

      <div className="card">
        <h3>{t("app.gate.text")}</h3>
        <article className="reader" lang={book.language} style={{ padding: "8px 0" }}>
          {draft}
        </article>
      </div>

      {view.issues.length > 0 ? (
        <div className="card">
          <h3>{t("app.gate.issues")}</h3>
          {view.issues.map((issue, index) => (
            <div key={index} className={`issue ${issue.severity}`}>
              <strong>{t(`gate.severity.${issue.severity}`)}</strong> · {issue.dimension}
              {issue.evidence ? <blockquote>{issue.evidence}</blockquote> : null}
              {issue.suggestion ? <p className="small">→ {issue.suggestion}</p> : null}
            </div>
          ))}
        </div>
      ) : null}

      <div className="card">
        <h3>{view.changes.length === 0 ? t("gate.noChanges") : t("gate.changes")}</h3>
        <ul>
          {view.changes.map((change, index) => (
            <li key={index}>{change}</li>
          ))}
        </ul>
        {view.problems.length > 0 ? (
          <>
            <h3 style={{ color: "var(--danger)" }}>{t("gate.problems")}</h3>
            <ul>
              {view.problems.map((line, index) => (
                <li key={index}>{line}</li>
              ))}
            </ul>
          </>
        ) : null}
        {view.warnings.length > 0 ? (
          <>
            <h3>{t("gate.warnings")}</h3>
            <ul>
              {view.warnings.map((line, index) => (
                <li key={index}>{line}</li>
              ))}
            </ul>
          </>
        ) : null}
        {view.diff ? (
          <>
            <button type="button" className="link" onClick={() => setShowDiff(!showDiff)}>
              {t("gate.diff", {
                added: view.diff.filter((l) => l.kind === "added").length,
                removed: view.diff.filter((l) => l.kind === "removed").length,
              })}
            </button>
            {showDiff ? (
              <div className="diff">
                {view.diff.map((line, index) => (
                  <div
                    key={index}
                    className={
                      line.kind === "added" ? "add" : line.kind === "removed" ? "del" : undefined
                    }
                  >
                    {line.kind === "added" ? "+ " : line.kind === "removed" ? "− " : "  "}
                    {line.text}
                  </div>
                ))}
              </div>
            ) : null}
          </>
        ) : null}
      </div>

      {rejecting ? (
        <div className="card">
          <h3>{t("app.gate.rejectTitle")}</h3>
          <label className="field">
            <span className="field-label">{t("app.gate.redoFrom")}</span>
            <select value={from} onChange={(e) => setFrom(e.target.value)}>
              {view.steps.map((step) => (
                <option key={step} value={step}>
                  {step}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">{t("gate.askNote")}</span>
            <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <div className="row">
            <button
              type="button"
              className="button primary"
              onClick={() =>
                onDecide({ action: "reject", from, note: note.trim() === "" ? null : note.trim() })
              }
            >
              {t("app.gate.redo")}
            </button>
            <button type="button" className="button" onClick={() => setRejecting(false)}>
              {t("app.common.cancel")}
            </button>
          </div>
        </div>
      ) : null}

      {!view.canAccept ? <p className="hint">{t("gate.cannotAccept")}</p> : null}
      <div className="gate-actions">
        <button
          type="button"
          className="button primary"
          disabled={!view.canAccept}
          onClick={() => onDecide({ action: "accept" })}
        >
          <Icon name="check" size={16} /> {t("app.gate.accept")}
        </button>
        <button type="button" className="button" onClick={() => onDecide({ action: "edit" })}>
          {t("app.gate.edit")}
        </button>
        <button type="button" className="button" onClick={() => setRejecting(true)}>
          {t("app.gate.reject")}
        </button>
        <span className="grow" />
        <button type="button" className="button" onClick={() => onDecide({ action: "pause" })}>
          {t("app.gate.pause")}
        </button>
      </div>
    </>
  );
}

function DraftEditor({
  draft,
  language,
  onDone,
}: {
  draft: { file: string; text: string };
  language: string;
  onDone: (text: string | null) => void;
}) {
  const t = useT();
  const [text, setText] = useState(draft.text);
  return (
    <div className="card">
      <h2>{t("app.gate.editTitle")}</h2>
      <p className="hint">{t("app.gate.editHint")}</p>
      <textarea
        className="editor"
        lang={language}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="gate-actions">
        <button type="button" className="button primary" onClick={() => onDone(text)}>
          {t("app.gate.saveEdit")}
        </button>
        <button type="button" className="button" onClick={() => onDone(null)}>
          {t("app.common.cancel")}
        </button>
      </div>
    </div>
  );
}

const LANGUAGES = ["en", "zh-Hans", "zh-Hant", "ja", "ko", "es", "fr", "de", "pt-BR", "ru", "ar"];
const MODES = ["assisted", "autonomous", "copilot"] as const;

function NewBookModal({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: (input: NewBookInput) => Promise<void>;
}) {
  const t = useT();
  const [title, setTitle] = useState("");
  const [language, setLanguage] = useState(navigator.language || "en");
  const [genre, setGenre] = useState("");
  const [mode, setMode] = useState<NewBookInput["mode"]>("assisted");
  const [brief, setBrief] = useState("");
  const [busy, setBusy] = useState(false);
  const ready = title.trim() !== "" && language.trim() !== "" && !busy;
  return (
    <Modal
      title={t("app.books.newTitle")}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className="button" onClick={onClose}>
            {t("app.common.cancel")}
          </button>
          <button
            type="button"
            className="button primary"
            disabled={!ready}
            onClick={() =>
              void (async () => {
                setBusy(true);
                await onCreate({
                  title: title.trim(),
                  language: language.trim(),
                  genre: genre.trim() || null,
                  mode,
                  brief: brief.trim() || null,
                });
                setBusy(false);
              })()
            }
          >
            {busy ? <span className="spinner" /> : null} {t("app.books.create")}
          </button>
        </>
      }
    >
      <label className="field">
        <span className="field-label">{t("app.books.bookTitle")}</span>
        <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <div className="row" style={{ alignItems: "flex-start" }}>
        <label className="field grow">
          <span className="field-label">{t("app.books.language")}</span>
          <input
            type="text"
            list="book-languages"
            value={language}
            onChange={(e) => setLanguage(e.target.value)}
          />
          <datalist id="book-languages">
            {LANGUAGES.map((tag) => (
              <option key={tag} value={tag} />
            ))}
          </datalist>
          <p className="hint">{t("app.books.languageHint")}</p>
        </label>
        <label className="field grow">
          <span className="field-label">{t("app.books.genre")}</span>
          <input type="text" value={genre} onChange={(e) => setGenre(e.target.value)} />
        </label>
      </div>
      <div className="field">
        <span className="field-label">{t("app.books.mode")}</span>
        <div className="segmented">
          {MODES.map((m) => (
            <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}>
              {t(`book.mode.${m}`)}
            </button>
          ))}
        </div>
        <p className="hint">{t(`app.books.modeHint.${mode}`)}</p>
      </div>
      <label className="field">
        <span className="field-label">{t("app.books.brief")}</span>
        <textarea rows={5} value={brief} onChange={(e) => setBrief(e.target.value)} />
        <p className="hint">{t("app.books.briefHint")}</p>
      </label>
    </Modal>
  );
}

const FORMATS: readonly ExportFormat[] = ["epub", "md", "txt"];

function ExportModal({
  onClose,
  onExport,
}: {
  onClose: () => void;
  onExport: (format: ExportFormat) => Promise<void>;
}) {
  const t = useT();
  const [format, setFormat] = useState<ExportFormat>("epub");
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      title={t("app.export.title")}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="button" onClick={onClose}>
            {t("app.common.cancel")}
          </button>
          <button
            type="button"
            className="button primary"
            disabled={busy}
            onClick={() =>
              void (async () => {
                setBusy(true);
                await onExport(format);
                setBusy(false);
              })()
            }
          >
            {busy ? <span className="spinner" /> : null} {t("app.export.save")}
          </button>
        </>
      }
    >
      <div className="choice-list" role="radiogroup" aria-label={t("app.export.title")}>
        {FORMATS.map((option) => (
          <label key={option} className={`choice${format === option ? " selected" : ""}`}>
            <input
              type="radio"
              name="export-format"
              checked={format === option}
              onChange={() => setFormat(option)}
            />
            <span>
              <strong>{t(`app.export.format.${option}`)}</strong>
              <span className="muted small">{t(`app.export.formatHint.${option}`)}</span>
            </span>
          </label>
        ))}
      </div>
    </Modal>
  );
}

function ImportModal({
  pick,
  unit,
  onClose,
  onResplit,
  onImport,
}: {
  pick: ImportPick;
  unit: string;
  onClose: () => void;
  onResplit: (split: string | null) => Promise<void>;
  onImport: (split: string | null) => void;
}) {
  const t = useT();
  const [split, setSplit] = useState("");
  const count = pick.chapters.length;
  const last = pick.firstChapter + count - 1;
  const pattern = () => (split.trim() === "" ? null : split.trim());
  return (
    <Modal
      title={t("app.import.title")}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className="button" onClick={onClose}>
            {t("app.common.cancel")}
          </button>
          <button
            type="button"
            className="button primary"
            disabled={count === 0}
            onClick={() => onImport(pattern())}
          >
            {t("app.import.start", { count })}
          </button>
        </>
      }
    >
      <p className="muted small">{pick.source}</p>
      <p>{t("cli.import.found", { count, first: pick.firstChapter, last })}</p>
      <ol className="import-list" start={pick.firstChapter}>
        {pick.chapters.map((chapter, i) => (
          <li key={i}>
            <span className="grow">{chapter.heading ?? t("cli.import.noHeading")}</span>
            <span className="muted small">
              {chapter.length} {unit}
            </span>
          </li>
        ))}
      </ol>
      {pick.skipped > 0 ? (
        <p className="hint">{t("cli.import.skipped", { count: pick.skipped })}</p>
      ) : null}
      {pick.empty > 0 ? (
        <p className="hint">{t("cli.import.empty", { count: pick.empty })}</p>
      ) : null}
      <label className="field">
        <span className="field-label">{t("app.import.split")}</span>
        <span className="row">
          <input
            type="text"
            className="grow"
            value={split}
            placeholder={t("app.import.splitPlaceholder")}
            onChange={(e) => setSplit(e.target.value)}
          />
          <button type="button" className="button" onClick={() => void onResplit(pattern())}>
            {t("app.import.resplit")}
          </button>
        </span>
        <span className="hint">{t("app.import.splitHint")}</span>
      </label>
      <p className="hint">{t("cli.import.cost")}</p>
    </Modal>
  );
}
