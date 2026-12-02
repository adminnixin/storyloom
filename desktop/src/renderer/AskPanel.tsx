/**
 * Ask: a chat with the agent beside the book. Tool calls show as small cards; a destructive
 * one waits for the author's Confirm. Chapters the agent writes run in the normal run panel.
 */
import { useEffect, useRef, useState } from "react";
import type { AskEvent, StoryloomApi } from "../shared/api";
import { useT } from "./i18n";
import { Icon } from "./ui";
import { restoreEvents } from "./restore-events";

type Entry =
  | { kind: "user"; text: string }
  | { kind: "answer"; text: string; stopped: boolean }
  | {
      kind: "tool";
      tool: string;
      change: boolean;
      args: string;
      result: string | null;
      ok: boolean;
    }
  | { kind: "error"; lines: string[] };

export function AskPanel({
  api,
  onClose,
  onAnswered,
}: {
  api: StoryloomApi;
  onClose: () => void;
  /** The agent may have changed the book (a chapter, the bible): reload what is shown. */
  onAnswered: () => void;
}) {
  const t = useT();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{
    question: string;
    requestId?: string | undefined;
  } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const completions = useRef(0);
  const answered = useRef(onAnswered);
  answered.current = onAnswered;

  useEffect(
    () =>
      restoreEvents(
        api.ask,
        (message) => {
          if (message.type === "confirm") {
            setBusy(true);
            setConfirm({ question: message.question, requestId: message.requestId });
            return;
          }
          if (message.type === "confirmed") {
            setConfirm(null);
            return;
          }
          if (message.type === "started") {
            setBusy(true);
            setEntries((all) => [...all, { kind: "user", text: message.question }]);
            return;
          }
          if (message.type === "finished") {
            completions.current++;
            setBusy(false);
            setConfirm(null);
            const result = message.result;
            setEntries((all) => [
              ...all,
              result.ok
                ? { kind: "answer", text: result.value.text, stopped: result.value.stopped }
                : { kind: "error", lines: result.error },
            ]);
            answered.current();
            return;
          }
          setEntries((all) => applyEvent(all, message.event));
        },
        (error) => setEntries((all) => [...all, { kind: "error", lines: [String(error)] }]),
      ),
    [api],
  );

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [entries, confirm]);

  const send = async () => {
    const text = question.trim();
    if (text === "" || busy) return;
    setQuestion("");
    setBusy(true);
    const before = completions.current;
    try {
      const result = await api.ask.send(text);
      if (!result.ok && completions.current === before)
        setEntries((all) => [...all, { kind: "error", lines: result.error }]);
    } catch (error) {
      setEntries((all) => [...all, { kind: "error", lines: [String(error)] }]);
    } finally {
      setBusy(false);
    }
  };

  const answer = (yes: boolean) => {
    void api.ask.confirm(yes, confirm?.requestId);
  };

  return (
    <aside className="ask-panel" aria-label={t("app.ask.title")}>
      <header className="ask-head">
        <h2 className="grow">{t("app.ask.title")}</h2>
        <button
          type="button"
          className="link small"
          disabled={busy || entries.length === 0}
          onClick={() => {
            setEntries([]);
            void api.ask.reset();
          }}
        >
          {t("app.ask.new")}
        </button>
        <button
          type="button"
          className="icon-button"
          onClick={onClose}
          aria-label={t("app.common.close")}
        >
          <Icon name="close" size={16} />
        </button>
      </header>
      <div className="ask-list" ref={list}>
        {entries.length === 0 ? <p className="muted small">{t("app.ask.hint")}</p> : null}
        {entries.map((entry, i) => (
          <EntryView key={i} entry={entry} />
        ))}
        {confirm !== null ? (
          <div className="ask-confirm" role="alertdialog" aria-label={t("app.ask.confirmTitle")}>
            <strong>{t("app.ask.confirmTitle")}</strong>
            <p>{confirm.question}</p>
            <div className="row">
              <button type="button" className="button" onClick={() => answer(false)}>
                {t("app.common.cancel")}
              </button>
              <button type="button" className="button danger" onClick={() => answer(true)}>
                {t("app.ask.confirm")}
              </button>
            </div>
          </div>
        ) : null}
        {busy && confirm === null ? (
          <p className="muted small">
            <span className="spinner" /> {t("app.ask.thinking")}
          </p>
        ) : null}
      </div>
      <form
        className="ask-input"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <textarea
          value={question}
          rows={3}
          placeholder={t("app.ask.placeholder")}
          aria-label={t("app.ask.placeholder")}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <button type="submit" className="button primary" disabled={busy || question.trim() === ""}>
          {t("app.ask.send")}
        </button>
      </form>
    </aside>
  );
}

function applyEvent(all: Entry[], event: AskEvent): Entry[] {
  switch (event.type) {
    case "tool":
      return [
        ...all,
        {
          kind: "tool",
          tool: event.tool,
          change: event.kind !== "read",
          args: JSON.stringify(event.args),
          result: null,
          ok: true,
        },
      ];
    case "result":
    case "declined": {
      // The newest card of this tool without a result gets it.
      const index = all.findLastIndex(
        (entry) => entry.kind === "tool" && entry.tool === event.tool && entry.result === null,
      );
      if (index < 0) return all;
      const card = all[index] as Extract<Entry, { kind: "tool" }>;
      const updated =
        event.type === "result"
          ? { ...card, result: event.preview, ok: event.ok }
          : { ...card, result: "", ok: false };
      return all.map((entry, i) => (i === index ? updated : entry));
    }
  }
}

function EntryView({ entry }: { entry: Entry }) {
  const t = useT();
  switch (entry.kind) {
    case "user":
      return <div className="ask-bubble user">{entry.text}</div>;
    case "answer":
      return (
        <div className={`ask-bubble answer${entry.stopped ? " stopped" : ""}`}>{entry.text}</div>
      );
    case "error":
      return (
        <div className="ask-bubble error">
          {entry.lines.map((line, i) => (
            <p key={i}>{line}</p>
          ))}
        </div>
      );
    case "tool":
      return (
        <div className={`ask-tool${entry.change ? " change" : ""}${entry.ok ? "" : " failed"}`}>
          <div className="row">
            <code className="grow">{entry.tool}</code>
            {entry.change ? <span className="chip">{t("app.ask.changes")}</span> : null}
            {entry.result === null ? <span className="spinner" /> : null}
          </div>
          <div className="muted small ask-args">{entry.args}</div>
          {entry.result !== null && entry.result !== "" ? (
            <div className="small ask-result">{entry.result}</div>
          ) : null}
          {entry.result === "" ? <div className="small">{t("app.ask.declined")}</div> : null}
        </div>
      );
  }
}
