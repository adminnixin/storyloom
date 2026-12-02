import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  isLanguageChoice,
  languageName,
  languageView,
  listUiLanguages,
  loadPreferences,
  savePreferences,
  uiLocaleDirs,
  uiLocaleFor,
} from "../../src/app/language.ts";
import { createProject, uiMessages } from "../../src/app/project.ts";
import { packageRoot } from "../../src/io/paths.ts";
import { makeTempDir } from "../helpers.ts";

const run = promisify(execFile);
const entry = path.join(packageRoot, "src", "cli", "index.ts");

async function storyloom(args: string[], cwd: string, env: NodeJS.ProcessEnv = {}) {
  try {
    const { stdout, stderr } = await run(process.execPath, [entry, ...args], {
      cwd,
      env: { ...process.env, LANG: "en_US.UTF-8", LC_ALL: "", STORYLOOM_UI_LANG: "", ...env },
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string };
    return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr };
  }
}

async function projectWithLocale(locale: string): Promise<string> {
  const { root } = await createProject(await makeTempDir());
  const file = path.join(root, "storyloom.config.yaml");
  const text = await readFile(file, "utf8");
  await writeFile(file, text.replace(/locale: auto/u, `locale: ${locale}`));
  return root;
}

describe("the app language", () => {
  it("lists every shipped locale by its own name", async () => {
    const languages = await listUiLanguages(uiLocaleDirs(null));
    expect(languages).toEqual(
      expect.arrayContaining([
        { tag: "en", name: "English" },
        { tag: "es", name: "Español" },
        { tag: "ja", name: "日本語" },
        { tag: "zh-CN", name: "简体中文" },
      ]),
    );
  });

  it("finds a language that a project adds as one file", async () => {
    const { root } = await createProject(await makeTempDir());
    await mkdir(path.join(root, "locales"), { recursive: true });
    await writeFile(path.join(root, "locales", "fr.json"), '{ "app.nav.books": "Livres" }');
    const languages = await listUiLanguages(uiLocaleDirs(root));
    // No "locale.name" in the file, so Intl names it.
    expect(languages).toContainEqual({ tag: "fr", name: "Français" });
    const { locale, messages } = await uiMessages(root, "fr");
    expect(locale).toBe("fr");
    expect(messages["app.nav.books"]).toBe("Livres");
    expect(messages["app.nav.settings"]).toBe("Settings");
  });

  it("lets the app's choice win over the project's ui.locale", async () => {
    const root = await projectWithLocale("ja");
    expect(await uiLocaleFor(root)).toBe("ja");
    expect(await uiLocaleFor(root, "auto")).toBe("ja");
    expect(await uiLocaleFor(root, "es")).toBe("es");
    const view = await languageView(root, "es");
    expect(view).toMatchObject({ choice: "es", active: "es", system: "ja" });
  });

  it("accepts only auto or a language with a file", async () => {
    const languages = await listUiLanguages(uiLocaleDirs(null));
    expect(isLanguageChoice("auto", languages)).toBe(true);
    expect(isLanguageChoice("ja", languages)).toBe(true);
    expect(isLanguageChoice("xx", languages)).toBe(false);
  });

  it("names a language without a file name of its own", () => {
    expect(languageName("ar", {})).toBe("العربية");
    expect(languageName("de", { "locale.name": "Deutsch (Schweiz)" })).toBe("Deutsch (Schweiz)");
  });

  it("keeps the desktop choice in a preferences file; a broken file means defaults", async () => {
    const file = path.join(await makeTempDir(), "preferences.json");
    expect(await loadPreferences(file)).toEqual({ version: 1, uiLocale: "auto" });
    await savePreferences(file, { version: 1, uiLocale: "zh-CN" });
    expect(await loadPreferences(file)).toEqual({ version: 1, uiLocale: "zh-CN" });
    await writeFile(file, "{ not json");
    expect(await loadPreferences(file)).toEqual({ version: 1, uiLocale: "auto" });
  });
});

describe("storyloom lang", () => {
  it("switches one run with --ui-lang or STORYLOOM_UI_LANG", async () => {
    const dir = await makeTempDir();
    const flag = await storyloom(["--ui-lang", "ja", "lang"], dir);
    expect(flag.stdout).toContain("表示言語: 日本語（ja）");
    const env = await storyloom(["lang"], dir, { STORYLOOM_UI_LANG: "es" });
    expect(env.stdout).toContain("Idioma de la aplicación: Español (es)");
  });

  it("saves the language in the project and answers in it", async () => {
    const { root } = await createProject(await makeTempDir());
    const set = await storyloom(["lang", "zh-CN"], root);
    expect(set.code).toBe(0);
    expect(set.stdout).toContain("界面语言已改为 简体中文");
    expect(await readFile(path.join(root, "storyloom.config.yaml"), "utf8")).toMatch(
      /locale: zh-CN/u,
    );
    const show = await storyloom(["lang", "--json"], root);
    expect(JSON.parse(show.stdout)).toMatchObject({ active: "zh-CN", choice: "zh-CN" });
  });

  it("refuses a language there is no file for", async () => {
    const { root } = await createProject(await makeTempDir());
    const result = await storyloom(["lang", "xx"], root);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('There is no language file for "xx"');
  });
});
