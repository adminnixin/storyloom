import path from "node:path";
import { z } from "zod";
import { listFileNames, readTextFileIfExists } from "../io/fs.ts";
import { FALLBACK_LOCALE, matchLocale } from "./locale.ts";

export type Messages = Readonly<Record<string, string>>;
export type MessageVars = Readonly<Record<string, string | number>>;

export interface I18n {
  readonly locale: string;
  /** Translates `key`, filling `{name}` placeholders from `vars`. An unknown key returns the key. */
  t(key: string, vars?: MessageVars): string;
  has(key: string): boolean;
}

/**
 * A broken locale file. Its message stays in English on purpose:
 * we cannot translate the error that stops us from loading translations.
 */
export class LocaleFileError extends Error {
  readonly file: string;

  constructor(file: string, detail: string) {
    super(`${file}: ${detail}`);
    this.name = "LocaleFileError";
    this.file = file;
  }
}

const messagesSchema = z.record(z.string(), z.string());
const PLACEHOLDER = /\{(\w+)\}/gu;
const LOCALE_FILE = /\.json$/u;

/** Builds a translator from catalogs ordered best match first (the last is usually English). */
export function createI18n(locale: string, catalogs: readonly Messages[]): I18n {
  const numberFormat = new Intl.NumberFormat(locale);
  const lookup = (key: string): string | undefined =>
    catalogs.find((catalog) => Object.hasOwn(catalog, key))?.[key];

  return {
    locale,
    has: (key) => lookup(key) !== undefined,
    t(key, vars = {}) {
      const template = lookup(key) ?? key;
      return template.replace(PLACEHOLDER, (match, name: string) => {
        const value = vars[name];
        if (value === undefined) return match;
        return typeof value === "number" ? numberFormat.format(value) : value;
      });
    },
  };
}

/**
 * Loads UI strings for `requested`. `dirs` are searched in priority order, so a project's
 * `locales/` folder can override single strings of the shipped files.
 */
export async function loadI18n(requested: string, dirs: readonly string[]): Promise<I18n> {
  const best = matchLocale(requested, await listLocales(dirs));
  const chain = best === FALLBACK_LOCALE ? [best] : [best, FALLBACK_LOCALE];
  const catalogs = await Promise.all(chain.map((tag) => loadCatalog(tag, dirs)));
  return createI18n(best, catalogs);
}

/**
 * All UI strings for `requested` as one flat catalog (English fills the gaps), for a UI that
 * translates on its own side, such as the desktop app's window.
 */
export async function loadMessages(
  requested: string,
  dirs: readonly string[],
): Promise<{ locale: string; messages: Messages }> {
  const best = matchLocale(requested, await listLocales(dirs));
  const fallback = await loadCatalog(FALLBACK_LOCALE, dirs);
  const own = best === FALLBACK_LOCALE ? {} : await loadCatalog(best, dirs);
  return { locale: best, messages: { ...fallback, ...own } };
}

/** Locale tags that have a `<tag>.json` file in any of `dirs`. */
export async function listLocales(dirs: readonly string[]): Promise<string[]> {
  const names = await Promise.all(dirs.map((dir) => listFileNames(dir)));
  const tags = names
    .flat()
    .flatMap((name) => (LOCALE_FILE.test(name) ? [name.replace(LOCALE_FILE, "")] : []));
  return [...new Set(tags)].sort();
}

export async function loadCatalog(tag: string, dirs: readonly string[]): Promise<Messages> {
  const merged: Record<string, string> = {};
  // Lowest priority first, so earlier folders overwrite later ones.
  for (const dir of [...dirs].reverse()) {
    const file = path.join(dir, `${tag}.json`);
    const text = await readTextFileIfExists(file);
    if (text !== undefined) Object.assign(merged, parseCatalog(file, text));
  }
  return merged;
}

function parseCatalog(file: string, text: string): Messages {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new LocaleFileError(file, error instanceof Error ? error.message : String(error));
  }
  const result = messagesSchema.safeParse(data);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new LocaleFileError(
      file,
      `${issue?.path.join(".") ?? ""} ${issue?.message ?? ""}`.trim(),
    );
  }
  return result.data;
}

let active: I18n = createI18n(FALLBACK_LOCALE, []);

/** Sets the translator used by `t()`. The CLI calls this once at startup. */
export function setActiveI18n(i18n: I18n): void {
  active = i18n;
}

export function activeI18n(): I18n {
  return active;
}

/** Translates a UI string with the active translator. Every user-facing string goes through this. */
export function t(key: string, vars?: MessageVars): string {
  return active.t(key, vars);
}
