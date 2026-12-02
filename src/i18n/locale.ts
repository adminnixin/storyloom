/** The UI locale used when nothing better matches. Its file is the source of truth for keys. */
export const FALLBACK_LOCALE = "en";

const POSIX_LOCALE_VARS = ["LC_ALL", "LC_MESSAGES", "LANG"] as const;

/** Returns the canonical form of a BCP-47 tag (e.g. "zh-cn" → "zh-CN"), or undefined if invalid. */
export function canonicalizeLocale(tag: string): string | undefined {
  try {
    return Intl.getCanonicalLocales(tag)[0];
  } catch {
    return undefined;
  }
}

/**
 * Guesses the user's language. POSIX variables win when set (e.g. "zh_CN.UTF-8"),
 * otherwise the OS locale reported by Intl is used.
 */
export function detectSystemLocale(env: NodeJS.ProcessEnv = process.env): string {
  for (const name of POSIX_LOCALE_VARS) {
    const value = env[name];
    if (!value || value === "C" || value === "POSIX" || value.startsWith("C.")) continue;
    const base = value.split(/[.@]/u)[0] ?? "";
    const tag = canonicalizeLocale(base.replaceAll("_", "-"));
    if (tag) return tag;
  }
  return Intl.DateTimeFormat().resolvedOptions().locale;
}

/**
 * Picks the best available locale for `requested`:
 * same language + script + region first, then same language + script, then the fallback.
 * So "zh-Hans" → "zh-CN", "es-MX" → "es", and "zh-TW" (Traditional) does not get "zh-CN".
 */
export function matchLocale(
  requested: string,
  available: readonly string[],
  fallback: string = FALLBACK_LOCALE,
): string {
  const wanted = toMaximizedLocale(requested);
  if (!wanted) return fallback;

  const candidates = available.flatMap((tag) => {
    const locale = toMaximizedLocale(tag);
    return locale ? [{ tag, locale }] : [];
  });

  const exact = candidates.find((c) => c.locale.baseName === wanted.baseName);
  if (exact) return exact.tag;

  const sameScript = candidates.find(
    (c) => c.locale.language === wanted.language && c.locale.script === wanted.script,
  );
  return sameScript?.tag ?? fallback;
}

function toMaximizedLocale(tag: string): Intl.Locale | undefined {
  try {
    return new Intl.Locale(tag).maximize();
  } catch {
    return undefined;
  }
}
