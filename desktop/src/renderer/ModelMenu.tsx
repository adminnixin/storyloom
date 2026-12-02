/** A searchable model list grouped by provider, opened from a button. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ModelChoice, ModelRef } from "../shared/api";
import { useLocale, useT } from "./i18n";
import { Avatar, Icon } from "./ui";

const same = (a: ModelRef | null, b: ModelRef) =>
  a !== null && a.provider === b.provider && a.model === b.model;

export function ModelMenu({
  value,
  choices,
  onPick,
  label,
  placeholder,
  header,
  footer,
  resetLabel,
  onReset,
  compact = false,
}: {
  value: ModelRef | null;
  choices: readonly ModelChoice[];
  onPick: (ref: ModelRef) => void;
  /** Accessible name of the button. */
  label: string;
  /** Shown on the button when `value` is null. */
  placeholder?: string;
  header?: ReactNode;
  footer?: (close: () => void) => ReactNode;
  /** An extra first entry, e.g. "Use the default model". */
  resetLabel?: string;
  onReset?: () => void;
  compact?: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const groups = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase(locale);
    const map = new Map<string, { label: string; items: ModelChoice[] }>();
    for (const choice of choices) {
      const text =
        `${choice.providerLabel} ${choice.provider} ${choice.model} ${choice.label ?? ""}`.toLocaleLowerCase(
          locale,
        );
      if (needle !== "" && !text.includes(needle)) continue;
      const group = map.get(choice.provider) ?? { label: choice.providerLabel, items: [] };
      group.items.push(choice);
      map.set(choice.provider, group);
    }
    return [...map.entries()];
  }, [choices, query, locale]);

  const current = value ? choices.find((c) => same(value, c)) : undefined;
  const close = () => {
    setOpen(false);
    setQuery("");
  };

  return (
    <div className={`model-menu${compact ? " compact" : ""}`} ref={root}>
      <button
        type="button"
        className="model-button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen(!open)}
      >
        {value ? <Avatar name={current?.providerLabel ?? value.provider} /> : null}
        <span className="model-button-text">
          {value ? (
            <>
              <span className="model-name">{current?.label ?? value.model}</span>
              {!compact ? (
                <span className="model-provider">{current?.providerLabel ?? value.provider}</span>
              ) : null}
            </>
          ) : (
            <span className="muted">{placeholder ?? "—"}</span>
          )}
        </span>
        <Icon name="chevron" size={16} />
      </button>
      {open ? (
        <div className="model-popover">
          {header}
          <label className="search">
            <Icon name="search" size={16} />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("app.models.search")}
              aria-label={t("app.models.search")}
            />
          </label>
          <div className="model-list" role="listbox" aria-label={label}>
            {resetLabel && onReset ? (
              <button
                type="button"
                role="option"
                aria-selected={value === null}
                className={`model-option reset${value === null ? " selected" : ""}`}
                onClick={() => {
                  onReset();
                  close();
                }}
              >
                <span>{resetLabel}</span>
                {value === null ? <Icon name="check" size={16} /> : null}
              </button>
            ) : null}
            {groups.length === 0 ? <p className="empty">{t("app.models.noMatch")}</p> : null}
            {groups.map(([provider, group]) => (
              <div key={provider} className="model-group">
                <div className="model-group-title">
                  <Avatar name={group.label} />
                  {group.label}
                </div>
                {group.items.map((choice) => {
                  const selected = same(value, choice);
                  return (
                    <button
                      key={choice.model}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className={`model-option${selected ? " selected" : ""}`}
                      onClick={() => {
                        onPick({ provider: choice.provider, model: choice.model });
                        close();
                      }}
                    >
                      <span className="model-option-name">{choice.label ?? choice.model}</span>
                      {choice.label ? <span className="muted small">{choice.model}</span> : null}
                      <span className="grow" />
                      {choice.usedBy.length > 0 ? (
                        <span className="chips">
                          {choice.usedBy.map((use) => (
                            <span className="chip" key={use}>
                              {use === "default" ? t("app.models.defaultChip") : use}
                            </span>
                          ))}
                        </span>
                      ) : null}
                      {selected ? <Icon name="check" size={16} /> : null}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
          {footer ? <div className="model-popover-foot">{footer(close)}</div> : null}
        </div>
      ) : null}
    </div>
  );
}
