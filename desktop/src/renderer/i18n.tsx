import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { UiStrings } from "../shared/api";

export type Vars = Readonly<Record<string, string | number>>;
export type Translate = (key: string, vars?: Vars) => string;

interface I18nValue {
  locale: string;
  t: Translate;
  /** Swaps every string in the window at once, e.g. after the author picks another language. */
  setStrings: (strings: UiStrings) => void;
}

const I18nContext = createContext<I18nValue>({
  locale: "en",
  t: (key) => key,
  setStrings: () => undefined,
});

/** Same rules as the core's t(): `{name}` placeholders, numbers in the UI language. */
export function makeTranslate(strings: UiStrings): Translate {
  const numbers = new Intl.NumberFormat(strings.locale);
  return (key, vars = {}) =>
    (strings.messages[key] ?? key).replace(/\{(\w+)\}/gu, (match, name: string) => {
      const value = vars[name];
      if (value === undefined) return match;
      return typeof value === "number" ? numbers.format(value) : value;
    });
}

export function I18nProvider({ strings, children }: { strings: UiStrings; children: ReactNode }) {
  const [current, setStrings] = useState(strings);
  useEffect(() => {
    document.documentElement.lang = current.locale;
  }, [current.locale]);
  const value = useMemo(
    () => ({ locale: current.locale, t: makeTranslate(current), setStrings }),
    [current],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useT(): Translate {
  return useContext(I18nContext).t;
}

export function useLocale(): string {
  return useContext(I18nContext).locale;
}

export function useSetStrings(): (strings: UiStrings) => void {
  return useContext(I18nContext).setStrings;
}
