import { describe, expect, it } from "vitest";
import { canonicalizeLocale, detectSystemLocale, matchLocale } from "../src/i18n/locale.ts";

const shipped = ["en", "es", "ja", "zh-CN"];

describe("matchLocale", () => {
  it.each([
    ["en", "en"],
    ["en-GB", "en"],
    ["zh-CN", "zh-CN"],
    ["zh-Hans", "zh-CN"],
    ["zh", "zh-CN"],
    ["ja-JP", "ja"],
    ["es-MX", "es"],
    ["pt-BR", "en"],
    ["ar", "en"],
    ["zh-TW", "en"],
    ["not a tag", "en"],
  ])("%s → %s", (requested, expected) => {
    expect(matchLocale(requested, shipped)).toBe(expected);
  });

  it("prefers an exact region over another region of the same language", () => {
    expect(matchLocale("pt-PT", ["pt-BR", "pt-PT"])).toBe("pt-PT");
  });
});

describe("detectSystemLocale", () => {
  it("reads POSIX variables in priority order", () => {
    expect(detectSystemLocale({ LANG: "ja_JP.UTF-8" })).toBe("ja-JP");
    expect(detectSystemLocale({ LC_ALL: "es_ES@euro", LANG: "ja_JP.UTF-8" })).toBe("es-ES");
  });

  it("ignores the C locale and falls back to Intl", () => {
    const fromIntl = Intl.DateTimeFormat().resolvedOptions().locale;
    expect(detectSystemLocale({ LANG: "C.UTF-8" })).toBe(fromIntl);
    expect(detectSystemLocale({})).toBe(fromIntl);
  });
});

describe("canonicalizeLocale", () => {
  it("canonicalizes case and rejects invalid tags", () => {
    expect(canonicalizeLocale("zh-hans-cn")).toBe("zh-Hans-CN");
    expect(canonicalizeLocale("pt-br")).toBe("pt-BR");
    expect(canonicalizeLocale("auto")).toBeUndefined();
    expect(canonicalizeLocale("")).toBeUndefined();
  });
});
