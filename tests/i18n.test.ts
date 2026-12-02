import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createI18n, loadI18n, LocaleFileError } from "../src/i18n/index.ts";
import { packageLocalesDir } from "../src/io/paths.ts";
import { makeTempDir } from "./helpers.ts";

describe("createI18n", () => {
  const i18n = createI18n("en", [
    { hello: "Hello, {name}!", only: "first" },
    { only: "second", fb: "fallback" },
  ]);

  it("fills placeholders", () => {
    expect(i18n.t("hello", { name: "Mira" })).toBe("Hello, Mira!");
  });

  it("uses the first catalog that has the key", () => {
    expect(i18n.t("only")).toBe("first");
    expect(i18n.t("fb")).toBe("fallback");
  });

  it("returns the key for unknown keys and keeps unknown placeholders", () => {
    expect(i18n.t("nope")).toBe("nope");
    expect(i18n.t("hello")).toBe("Hello, {name}!");
    expect(i18n.has("hello")).toBe(true);
    expect(i18n.has("nope")).toBe(false);
  });

  it("formats numbers for the locale", () => {
    const de = createI18n("de", [{ n: "{n} Wörter" }]);
    expect(de.t("n", { n: 12345 })).toBe("12.345 Wörter");
  });
});

describe("loadI18n", () => {
  it("loads shipped locales with English as the fallback", async () => {
    const zh = await loadI18n("zh-Hans-CN", [packageLocalesDir]);
    expect(zh.locale).toBe("zh-CN");
    expect(zh.t("cli.help.usage")).toBe("用法：");

    const pt = await loadI18n("pt-BR", [packageLocalesDir]);
    expect(pt.locale).toBe("en");
    expect(pt.t("cli.help.usage")).toBe("Usage:");
  });

  it("lets a project folder override single strings and add languages", async () => {
    const projectLocales = await makeTempDir();
    await writeFile(
      path.join(projectLocales, "en.json"),
      JSON.stringify({ "cli.help.usage": "How to use:" }),
    );
    await writeFile(
      path.join(projectLocales, "fr.json"),
      JSON.stringify({ "cli.help.options": "Options :" }),
    );

    const en = await loadI18n("en", [projectLocales, packageLocalesDir]);
    expect(en.t("cli.help.usage")).toBe("How to use:");
    expect(en.t("cli.help.options")).toBe("Options:");

    const fr = await loadI18n("fr-FR", [projectLocales, packageLocalesDir]);
    expect(fr.locale).toBe("fr");
    expect(fr.t("cli.help.options")).toBe("Options :");
    expect(fr.t("cli.help.usage")).toBe("How to use:");
  });

  it("reports the path of a broken locale file", async () => {
    const dir = await makeTempDir();
    await writeFile(path.join(dir, "en.json"), "{ not json");
    await expect(loadI18n("en", [dir])).rejects.toBeInstanceOf(LocaleFileError);
    await expect(loadI18n("en", [dir])).rejects.toThrow(path.join(dir, "en.json"));
  });
});
