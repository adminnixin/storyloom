/**
 * The app's own language (menus, messages), which is separate from a book's language and from
 * the prompt language. Every `locales/<tag>.json` file is a language the author can pick.
 */
import path from "node:path";
import { z } from "zod";
import { peekUiLocale } from "../config/load.ts";
import { listLocales, loadCatalog } from "../i18n/index.ts";
import { detectSystemLocale, matchLocale } from "../i18n/locale.ts";
import { readTextFileIfExists, writeFileAtomic } from "../io/fs.ts";
import { CONFIG_FILE_NAME, packageLocalesDir } from "../io/paths.ts";

/** "Follow the system": the project's `ui.locale`, else the OS language. */
export const AUTO_LOCALE = "auto";

/** The key each locale file uses for its own name, e.g. "简体中文". */
const NAME_KEY = "locale.name";

/**
 * Environment variable that picks the UI language for one run, e.g. `STORYLOOM_UI_LANG=ja`.
 * It wins over the project's config, like `--ui-lang`.
 */
export const UI_LANG_ENV = "STORYLOOM_UI_LANG";

export interface UiLanguage {
  tag: string;
  /** The language's name in that language, so everyone can find their own. */
  name: string;
}

export interface LanguageView {
  /** What the author picked: a tag, or "auto". */
  choice: string;
  /** The language actually shown (the best match among the locale files). */
  active: string;
  /** The language "auto" would show: the project's `ui.locale`, else the OS language. */
  system: string;
  languages: UiLanguage[];
}

/** Where UI strings come from: the project's own `locales/` first, then the shipped files. */
export function uiLocaleDirs(root: string | null): string[] {
  return root === null ? [packageLocalesDir] : [path.join(root, "locales"), packageLocalesDir];
}

/**
 * The UI language to use. A `choice` from the app or the command line wins; with none (or
 * "auto"), the project's `ui.locale` decides, else the OS language.
 */
export async function uiLocaleFor(root: string | null, choice?: string | null): Promise<string> {
  if (choice && choice !== AUTO_LOCALE) return choice;
  if (root !== null) {
    const text = await readTextFileIfExists(path.join(root, CONFIG_FILE_NAME));
    const configured = text === undefined ? undefined : peekUiLocale(text);
    if (configured !== undefined && configured !== AUTO_LOCALE) return configured;
  }
  return detectSystemLocale();
}

/** Every language there is a locale file for, sorted by tag. */
export async function listUiLanguages(dirs: readonly string[]): Promise<UiLanguage[]> {
  const tags = await listLocales(dirs);
  return Promise.all(
    tags.map(async (tag) => ({ tag, name: languageName(tag, await loadCatalog(tag, dirs)) })),
  );
}

/** The file's own `locale.name`, else what Intl calls the language in that language. */
export function languageName(tag: string, messages: Readonly<Record<string, string>>): string {
  const own = messages[NAME_KEY]?.trim();
  if (own) return own;
  try {
    const name = new Intl.DisplayNames([tag], { type: "language" }).of(tag) ?? tag;
    return name.charAt(0).toLocaleUpperCase(tag) + name.slice(1);
  } catch {
    return tag;
  }
}

/** The language menu: the choice, what is shown because of it, and all the options. */
export async function languageView(root: string | null, choice: string): Promise<LanguageView> {
  const dirs = uiLocaleDirs(root);
  const languages = await listUiLanguages(dirs);
  const tags = languages.map((l) => l.tag);
  const active = matchLocale(await uiLocaleFor(root, choice), tags);
  const system = matchLocale(await uiLocaleFor(root, AUTO_LOCALE), tags);
  return { choice, active, system, languages };
}

/** True when `choice` is "auto" or one of the languages there is a file for. */
export function isLanguageChoice(choice: string, languages: readonly UiLanguage[]): boolean {
  return choice === AUTO_LOCALE || languages.some((l) => l.tag === choice);
}

const preferencesSchema = z.object({
  version: z.literal(1),
  uiLocale: z.string().min(1).default(AUTO_LOCALE),
});

export type AppPreferences = z.infer<typeof preferencesSchema>;

const DEFAULT_PREFERENCES: AppPreferences = { version: 1, uiLocale: AUTO_LOCALE };

/** The desktop app's own settings (not a project's). A missing or broken file means defaults. */
export async function loadPreferences(file: string): Promise<AppPreferences> {
  const text = await readTextFileIfExists(file);
  if (text === undefined) return { ...DEFAULT_PREFERENCES };
  try {
    const parsed = preferencesSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : { ...DEFAULT_PREFERENCES };
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export async function savePreferences(file: string, preferences: AppPreferences): Promise<void> {
  await writeFileAtomic(file, `${JSON.stringify(preferences, null, 2)}\n`);
}
