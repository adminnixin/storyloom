/**
 * `storyloom lang [tag]`: shows the UI languages there are, or saves one as the project's
 * `ui.locale`. A book's language is a separate setting (`book.yaml`).
 */
import path from "node:path";
import type { Command } from "commander";
import {
  AUTO_LOCALE,
  isLanguageChoice,
  listUiLanguages,
  uiLocaleDirs,
  uiLocaleFor,
} from "../app/language.ts";
import { findProjectRoot, formatConfigIssue, peekUiLocale } from "../config/load.ts";
import { editProjectConfig } from "../config/manage.ts";
import { activeI18n, loadI18n, t } from "../i18n/index.ts";
import { readTextFileIfExists } from "../io/fs.ts";
import { CONFIG_FILE_NAME } from "../io/paths.ts";
import { requireProject } from "./context.ts";
import { fail, getGlobalOptions, printJson, printLines } from "./output.ts";

export function registerLang(program: Command): void {
  program
    .command("lang")
    .description(t("cli.lang.description"))
    .argument("[tag]", t("cli.lang.argument"))
    .action(async (tag: string | undefined, _flags: unknown, command: Command) => {
      if (tag === undefined) await showLanguages(command);
      else await setLanguage(command, tag);
    });
}

async function showLanguages(command: Command): Promise<void> {
  const { json } = getGlobalOptions(command);
  const root = (await findProjectRoot(process.cwd())) ?? null;
  const languages = await listUiLanguages(uiLocaleDirs(root));
  const active = activeI18n().locale;
  const text =
    root === null ? undefined : await readTextFileIfExists(path.join(root, CONFIG_FILE_NAME));
  const choice = (text === undefined ? undefined : peekUiLocale(text)) ?? AUTO_LOCALE;
  if (json) {
    printJson({ ok: true, command: "lang", active, choice, languages });
    return;
  }
  const name = languages.find((l) => l.tag === active)?.name ?? active;
  printLines([
    t("cli.lang.current", { name, tag: active }),
    ...(root === null ? [] : [t("cli.lang.choice", { choice })]),
    "",
    t("cli.lang.available"),
    ...languages.map((l) => `  ${l.tag === active ? "*" : " "} ${l.tag.padEnd(8)} ${l.name}`),
    "",
    t("cli.lang.hint"),
  ]);
}

async function setLanguage(command: Command, tag: string): Promise<void> {
  const context = await requireProject(command, "lang");
  if (!context) return;
  const { json } = context.options;
  const languages = await listUiLanguages(uiLocaleDirs(context.root));
  if (!isLanguageChoice(tag, languages)) {
    fail(json, "lang", [
      t("cli.lang.unknown", { tag, tags: languages.map((l) => l.tag).join(", ") }),
    ]);
    return;
  }
  const outcome = await editProjectConfig(context.root, (editor) => {
    editor.set(["ui", "locale"], tag);
    return undefined;
  });
  if (!outcome.ok) {
    fail(
      json,
      "lang",
      "error" in outcome
        ? [t(outcome.error.messageKey, outcome.error.vars)]
        : outcome.issues.map((issue) => formatConfigIssue(issue, outcome.file)),
    );
    return;
  }
  if (json) {
    printJson({ ok: true, command: "lang", choice: tag, file: outcome.file });
    return;
  }
  // Said in the new language, so the author sees the switch worked.
  const next = await loadI18n(await uiLocaleFor(context.root), uiLocaleDirs(context.root));
  const name = languages.find((l) => l.tag === tag)?.name ?? tag;
  printLines([
    tag === AUTO_LOCALE
      ? next.t("cli.lang.setAuto", { file: outcome.file })
      : next.t("cli.lang.set", { name, file: outcome.file }),
  ]);
}
