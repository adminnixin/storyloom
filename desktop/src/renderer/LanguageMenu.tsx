/**
 * Picks the app's language (menus and messages). The list comes from the locale files, so a
 * new `locales/<tag>.json` shows up here without any code change. Books keep their own language.
 */
import { useEffect, useRef, useState } from "react";
import type { LanguageView, StoryloomApi } from "../shared/api";
import { useSetStrings, useT } from "./i18n";
import { Icon } from "./ui";

const AUTO = "auto";

export function LanguageMenu({
  api,
  onError,
  variant,
}: {
  api: StoryloomApi;
  onError: (lines: string[]) => void;
  /** "rail": an icon in the side rail; "button": the icon with the language's name. */
  variant: "rail" | "button";
}) {
  const t = useT();
  const setStrings = useSetStrings();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<LanguageView | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void api.app.languages().then(setView);
  }, [api]);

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

  const pick = async (choice: string) => {
    setOpen(false);
    const result = await api.app.setLanguage(choice);
    if (!result.ok) {
      onError(result.error);
      return;
    }
    setStrings(result.value);
    setView(await api.app.languages());
  };

  const label = t("app.language.label");
  const nameOf = (tag: string) => view?.languages.find((l) => l.tag === tag)?.name ?? tag;
  const activeName = view ? nameOf(view.active) : "";
  const options = [
    { tag: AUTO, name: t("app.language.auto"), detail: view ? nameOf(view.system) : "" },
    ...(view?.languages.map((l) => ({ tag: l.tag, name: l.name, detail: l.tag })) ?? []),
  ];

  return (
    <div className={`language-menu ${variant}`} ref={root}>
      <button
        type="button"
        className={variant === "rail" ? `rail-button${open ? " active" : ""}` : "button"}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        title={variant === "rail" ? `${label}: ${activeName}` : label}
        onClick={() => setOpen(!open)}
      >
        <Icon name="globe" size={variant === "rail" ? 20 : 16} />
        {variant === "button" ? <span>{activeName}</span> : null}
      </button>
      {open && view ? (
        <div className="language-popover">
          <div className="language-title">{label}</div>
          <div role="listbox" aria-label={label}>
            {options.map((option) => {
              const selected = view.choice === option.tag;
              return (
                <button
                  key={option.tag}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  lang={option.tag === AUTO ? undefined : option.tag}
                  className={`model-option${selected ? " selected" : ""}${option.tag === AUTO ? " reset" : ""}`}
                  onClick={() => void pick(option.tag)}
                >
                  <span>{option.name}</span>
                  <span className="muted small">{option.detail}</span>
                  <span className="grow" />
                  {selected ? <Icon name="check" size={16} /> : null}
                </button>
              );
            })}
          </div>
          <p className="muted small language-hint">{t("app.language.hint")}</p>
          <p className="muted small language-hint">{t("app.language.addHint")}</p>
        </div>
      ) : null}
    </div>
  );
}
