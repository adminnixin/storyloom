import { Command, type ErrorOptions } from "commander";
import { t } from "../i18n/index.ts";

/** Commander prints these headings in English; we swap them for UI strings. */
const HELP_TITLE_KEYS: Readonly<Record<string, string>> = {
  "Usage:": "cli.help.usage",
  "Arguments:": "cli.help.arguments",
  "Options:": "cli.help.options",
  "Commands:": "cli.help.commands",
  "Global Options:": "cli.help.globalOptions",
};

const ERROR_KEYS: Readonly<Record<string, string>> = {
  "commander.unknownOption": "cli.error.unknownOption",
  "commander.unknownCommand": "cli.error.unknownCommand",
  "commander.missingArgument": "cli.error.missingArgument",
  "commander.optionMissingArgument": "cli.error.optionMissingArgument",
  "commander.excessArguments": "cli.error.excessArguments",
  "commander.missingMandatoryOptionValue": "cli.error.missingOption",
  "commander.invalidArgument": "cli.error.invalidChoice",
};

/** A Commander command whose parse errors are shown in the UI language. */
export class LocalizedCommand extends Command {
  override createCommand(name?: string): LocalizedCommand {
    return new LocalizedCommand(name);
  }

  override error(message: string, errorOptions?: ErrorOptions): never {
    const key = errorOptions?.code === undefined ? undefined : ERROR_KEYS[errorOptions.code];
    // Commander quotes the offending option, command or argument: "unknown option '--x'".
    const name = /'([^']*)'/u.exec(message)?.[1] ?? "";
    return super.error(key === undefined ? message : t(key, { name }), errorOptions);
  }
}

/** The root `storyloom` command with global options. Subcommands inherit these settings. */
export function createProgram(version: string): LocalizedCommand {
  const program = new LocalizedCommand("storyloom");
  program
    .description(t("cli.description"))
    .version(version, "-V, --version", t("cli.option.version"))
    .helpOption("-h, --help", t("cli.option.help"))
    .helpCommand("help [command]", t("cli.command.help"))
    .option("--json", t("cli.option.json"))
    .option("-y, --yes", t("cli.option.yes"))
    .option("--book <id>", t("cli.option.book"))
    .option("--ui-lang <tag>", t("cli.option.uiLang"))
    .configureHelp({
      showGlobalOptions: true,
      styleTitle: (title) => {
        const key = HELP_TITLE_KEYS[title];
        return key === undefined ? title : t(key);
      },
    })
    .exitOverride();
  return program;
}
