/**
 * `storyloom provider …` and `storyloom models …`: add providers from presets, save API
 * keys, fetch and pick models, and switch the model of every agent or of one route.
 */
import type { Command } from "commander";
import { isEnvSet, loadProjectEnv, saveProjectEnvValue } from "../config/env.ts";
import { formatConfigIssue } from "../config/load.ts";
import {
  addModels,
  addProvider,
  clearRoute,
  editProjectConfig,
  formatModelRef,
  modelChoices,
  parseModelRef,
  removeModels,
  removeProvider,
  setProviderEnabled,
  useModel,
  type ConfigChange,
  type EditOutcome,
} from "../config/manage.ts";
import { loadPresets } from "../config/presets.ts";
import { formatIssue } from "../config/yaml.ts";
import { t } from "../i18n/index.ts";
import { fetchProviderModels } from "../llm/catalog.ts";
import { LLMError } from "../llm/errors.ts";
import { requireProject, type ProjectContext } from "./context.ts";
import { describeLLMError, fail, printJson, printLines } from "./output.ts";
import { readSecret, terminalConfirm } from "./prompt.ts";

export function registerModels(program: Command): void {
  registerProviderCommands(program);
  registerModelCommands(program);
}

/** Runs a config change and reports the outcome. Returns the new config when it worked. */
async function change(
  context: ProjectContext,
  name: string,
  edit: ConfigChange,
): Promise<Extract<EditOutcome, { ok: true }> | undefined> {
  const outcome = await editProjectConfig(context.root, edit);
  if (outcome.ok) return outcome;
  const { json } = context.options;
  if ("error" in outcome) fail(json, name, [t(outcome.error.messageKey, outcome.error.vars)]);
  else
    fail(json, name, [
      t("models.error.wouldBreak"),
      ...outcome.issues.map((issue) => `  ${formatConfigIssue(issue, outcome.file)}`),
    ]);
  return undefined;
}

function registerProviderCommands(program: Command): void {
  const provider = program.command("provider").description(t("cli.provider.description"));

  provider
    .command("list")
    .description(t("cli.provider.list.description"))
    .option("--presets", t("cli.provider.list.option.presets"))
    .action(async (flags: { presets?: boolean }, command: Command) => {
      if (flags.presets === true) {
        const root = (await requireProject(command, "provider list"))?.root;
        if (root === undefined) return;
        const presets = await loadPresets(root);
        const json = command.optsWithGlobals<{ json?: boolean }>().json === true;
        if (!presets.ok) {
          fail(
            json,
            "provider list",
            presets.issues.map((issue) => formatIssue(issue, presets.file)),
          );
          return;
        }
        if (json) {
          printJson({
            ok: true,
            command: "provider list",
            file: presets.file,
            presets: presets.presets,
          });
          return;
        }
        printLines([
          t("cli.provider.presets.title", { file: presets.file }),
          ...presets.presets.map(
            (p) =>
              `  ${t("cli.provider.presets.line", { id: p.id, label: p.label, baseURL: p.baseURL })}`,
          ),
          "",
          t("cli.provider.presets.hint"),
        ]);
        return;
      }
      const context = await requireProject(command, "provider list");
      if (!context) return;
      const env = await loadProjectEnv(context.root);
      const rows = Object.entries(context.config.providers).map(([name, p]) => ({
        name,
        label: p.label ?? null,
        enabled: p.enabled,
        baseURL: p.baseURL,
        api: p.api,
        apiKeyEnv: p.apiKeyEnv,
        key: p.apiKeyEnv === null ? "notNeeded" : isEnvSet(env, p.apiKeyEnv) ? "set" : "missing",
        models: p.models.map((m) => m.id),
      }));
      if (context.options.json) {
        printJson({ ok: true, command: "provider list", providers: rows });
        return;
      }
      const lines = [t("cli.provider.list.title")];
      for (const row of rows) {
        lines.push(
          `  ${t(row.enabled ? "cli.provider.list.on" : "cli.provider.list.off", {
            name: row.name,
            label: row.label === null ? row.name : `${row.name} (${row.label})`,
            baseURL: row.baseURL,
            api: row.api,
          })}`,
          `    ${t(`cli.provider.key.${row.key}`, { env: row.apiKeyEnv ?? "" })}`,
          `    ${t("cli.provider.list.models", {
            count: row.models.length,
            models: row.models.length > 0 ? row.models.join(", ") : "—",
          })}`,
        );
      }
      printLines(lines);
    });

  provider
    .command("add")
    .description(t("cli.provider.add.description"))
    .argument("<preset>", t("cli.provider.add.argument.preset"))
    .option("--name <name>", t("cli.provider.add.option.name"))
    .option("--base-url <url>", t("cli.provider.add.option.baseUrl"))
    .option("--key-env <NAME>", t("cli.provider.add.option.keyEnv"))
    .action(
      async (
        presetId: string,
        flags: { name?: string; baseUrl?: string; keyEnv?: string },
        command: Command,
      ) => {
        const context = await requireProject(command, "provider add");
        if (!context) return;
        const { json } = context.options;
        const presets = await loadPresets(context.root);
        if (!presets.ok) {
          fail(
            json,
            "provider add",
            presets.issues.map((issue) => formatIssue(issue, presets.file)),
          );
          return;
        }
        const preset = presets.presets.find((p) => p.id === presetId);
        if (!preset) {
          fail(json, "provider add", [
            t("models.error.unknownPreset", {
              preset: presetId,
              presets: presets.presets.map((p) => p.id).join(", "),
            }),
          ]);
          return;
        }
        const name = flags.name ?? preset.id;
        const done = await change(
          context,
          "provider add",
          addProvider(preset, name, {
            ...(flags.baseUrl !== undefined ? { baseURL: flags.baseUrl } : {}),
            ...(flags.keyEnv !== undefined ? { apiKeyEnv: flags.keyEnv } : {}),
          }),
        );
        if (!done) return;
        const added = done.config.providers[name];
        if (json) {
          printJson({ ok: true, command: "provider add", provider: name, settings: added });
          return;
        }
        printLines([
          t("cli.provider.add.done", { name, label: added?.label ?? name, file: done.file }),
          ...(added?.apiKeyEnv
            ? [t("cli.provider.add.nextKey", { name, keyURL: preset.keyURL ?? "—" })]
            : []),
          t("cli.provider.add.nextModels", { name }),
        ]);
      },
    );

  provider
    .command("remove")
    .description(t("cli.provider.remove.description"))
    .argument("<name>", t("cli.provider.argument.name"))
    .action(async (name: string, _flags: unknown, command: Command) => {
      const context = await requireProject(command, "provider remove");
      if (!context) return;
      const { json, yes } = context.options;
      if (!(await terminalConfirm(yes)(t("cli.provider.remove.confirm", { name })))) {
        fail(json, "provider remove", [t("cli.provider.remove.cancelled")]);
        return;
      }
      const done = await change(context, "provider remove", removeProvider(name));
      if (!done) return;
      if (json) printJson({ ok: true, command: "provider remove", provider: name });
      else printLines([t("cli.provider.remove.done", { name })]);
    });

  for (const enabled of [true, false]) {
    const verb = enabled ? "enable" : "disable";
    provider
      .command(verb)
      .description(t(`cli.provider.${verb}.description`))
      .argument("<name>", t("cli.provider.argument.name"))
      .action(async (name: string, _flags: unknown, command: Command) => {
        const context = await requireProject(command, `provider ${verb}`);
        if (!context) return;
        const done = await change(context, `provider ${verb}`, setProviderEnabled(name, enabled));
        if (!done) return;
        if (context.options.json)
          printJson({ ok: true, command: `provider ${verb}`, provider: name });
        else printLines([t(`cli.provider.${verb}.done`, { name })]);
      });
  }

  provider
    .command("key")
    .description(t("cli.provider.key.description"))
    .argument("<name>", t("cli.provider.argument.name"))
    .action(async (name: string, _flags: unknown, command: Command) => {
      const context = await requireProject(command, "provider key");
      if (!context) return;
      const { json } = context.options;
      const settings = context.config.providers[name];
      if (!settings) {
        fail(json, "provider key", [t("models.error.unknownProvider", { provider: name })]);
        return;
      }
      if (settings.apiKeyEnv === null) {
        fail(json, "provider key", [t("cli.provider.key.notNeededForProvider", { name })]);
        return;
      }
      const value = await readSecret(t("cli.provider.key.ask", { name, env: settings.apiKeyEnv }));
      if (value === "") {
        fail(json, "provider key", [t("cli.provider.key.empty")]);
        return;
      }
      await saveProjectEnvValue(context.root, settings.apiKeyEnv, value);
      if (json)
        printJson({ ok: true, command: "provider key", provider: name, env: settings.apiKeyEnv });
      else printLines([t("cli.provider.key.saved", { env: settings.apiKeyEnv })]);
    });
}

function registerModelCommands(program: Command): void {
  const models = program.command("models").description(t("cli.models.description"));

  models
    .command("list")
    .description(t("cli.models.list.description"))
    .action(async (_flags: unknown, command: Command) => {
      const context = await requireProject(command, "models list");
      if (!context) return;
      const { config } = context;
      const choices = modelChoices(config);
      const base = config.models.default;
      const routes = Object.entries(config.models.routes).map(([route, r]) => ({
        route,
        provider: r.provider ?? base.provider,
        model: r.model ?? base.model,
      }));
      if (context.options.json) {
        printJson({
          ok: true,
          command: "models list",
          default: { provider: base.provider, model: base.model },
          routes,
          models: choices,
        });
        return;
      }
      const lines = [
        t("cli.models.list.default", { model: formatModelRef(base) }),
        ...routes.map(
          (r) => `  ${t("cli.models.list.route", { route: r.route, model: formatModelRef(r) })}`,
        ),
        "",
        t("cli.models.list.saved"),
      ];
      if (choices.length === 0) lines.push(`  ${t("cli.models.list.none")}`);
      for (const choice of choices)
        lines.push(
          `  ${formatModelRef(choice)}${choice.label ? ` (${choice.label})` : ""}${
            choice.usedBy.length > 0 ? `  ← ${choice.usedBy.join(", ")}` : ""
          }`,
        );
      lines.push("", t("cli.models.list.hint"));
      printLines(lines);
    });

  models
    .command("fetch")
    .description(t("cli.models.fetch.description"))
    .argument("<provider>", t("cli.provider.argument.name"))
    .option("--add <ids...>", t("cli.models.fetch.option.add"))
    .option("--all", t("cli.models.fetch.option.all"))
    .action(async (name: string, flags: { add?: string[]; all?: boolean }, command: Command) => {
      const context = await requireProject(command, "models fetch");
      if (!context) return;
      const { json } = context.options;
      const env = await loadProjectEnv(context.root);
      let listed;
      try {
        listed = await fetchProviderModels(context.config, env, name);
      } catch (error) {
        if (!(error instanceof LLMError)) throw error;
        fail(json, "models fetch", [
          error.kind === "missing_key"
            ? t("cli.models.fetch.noKey", { name, env: error.message })
            : describeLLMError({ kind: error.kind, message: error.message, provider: name }),
        ]);
        return;
      }
      const ids = listed.map((m) => m.id);
      const wanted = flags.all === true ? ids : (flags.add ?? []);
      const unknown = wanted.filter((id) => !ids.includes(id));
      let saved = context.config.providers[name]?.models.map((m) => m.id) ?? [];
      if (wanted.length > 0) {
        const done = await change(context, "models fetch", addModels(name, wanted));
        if (!done) return;
        saved = done.config.providers[name]?.models.map((m) => m.id) ?? [];
      }
      if (json) {
        printJson({
          ok: true,
          command: "models fetch",
          provider: name,
          models: listed,
          saved,
          unknown,
        });
        return;
      }
      const lines = [t("cli.models.fetch.title", { name, count: ids.length })];
      for (const id of ids) lines.push(`  ${saved.includes(id) ? "✓" : " "} ${id}`);
      if (unknown.length > 0)
        lines.push("", t("cli.models.fetch.unknown", { ids: unknown.join(", ") }));
      lines.push(
        "",
        wanted.length > 0
          ? t("cli.models.fetch.saved", { count: wanted.length, name })
          : t("cli.models.fetch.hint", { name }),
      );
      printLines(lines);
    });

  models
    .command("add")
    .description(t("cli.models.add.description"))
    .argument("<provider>", t("cli.provider.argument.name"))
    .argument("<ids...>", t("cli.models.argument.ids"))
    .action(async (name: string, ids: string[], _flags: unknown, command: Command) => {
      const context = await requireProject(command, "models add");
      if (!context) return;
      const done = await change(context, "models add", addModels(name, ids));
      if (!done) return;
      const saved = done.config.providers[name]?.models.map((m) => m.id) ?? [];
      if (context.options.json)
        printJson({ ok: true, command: "models add", provider: name, saved });
      else printLines([t("cli.models.add.done", { name, models: saved.join(", ") })]);
    });

  models
    .command("remove")
    .description(t("cli.models.remove.description"))
    .argument("<provider>", t("cli.provider.argument.name"))
    .argument("<ids...>", t("cli.models.argument.ids"))
    .action(async (name: string, ids: string[], _flags: unknown, command: Command) => {
      const context = await requireProject(command, "models remove");
      if (!context) return;
      const done = await change(context, "models remove", removeModels(name, ids));
      if (!done) return;
      const saved = done.config.providers[name]?.models.map((m) => m.id) ?? [];
      if (context.options.json)
        printJson({ ok: true, command: "models remove", provider: name, saved });
      else
        printLines([
          t("cli.models.remove.done", { name, models: saved.length > 0 ? saved.join(", ") : "—" }),
        ]);
    });

  models
    .command("use")
    .description(t("cli.models.use.description"))
    .argument("<model>", t("cli.models.use.argument.model"))
    .option("--agent <route>", t("cli.models.use.option.agent"))
    .action(async (text: string, flags: { agent?: string }, command: Command) => {
      const context = await requireProject(command, "models use");
      if (!context) return;
      const ref = parseModelRef(text);
      if (!ref) {
        fail(context.options.json, "models use", [t("models.error.badRef", { model: text })]);
        return;
      }
      const done = await change(context, "models use", useModel(ref, flags.agent));
      if (!done) return;
      if (context.options.json) {
        printJson({ ok: true, command: "models use", ...ref, route: flags.agent ?? null });
        return;
      }
      printLines([
        flags.agent === undefined
          ? t("cli.models.use.doneDefault", { model: formatModelRef(ref) })
          : t("cli.models.use.doneRoute", { model: formatModelRef(ref), route: flags.agent }),
      ]);
    });

  models
    .command("reset")
    .description(t("cli.models.reset.description"))
    .argument("<route>", t("cli.models.reset.argument.route"))
    .action(async (route: string, _flags: unknown, command: Command) => {
      const context = await requireProject(command, "models reset");
      if (!context) return;
      const done = await change(context, "models reset", clearRoute(route));
      if (!done) return;
      if (context.options.json) printJson({ ok: true, command: "models reset", route });
      else
        printLines([
          t("cli.models.reset.done", { route, model: formatModelRef(done.config.models.default) }),
        ]);
    });
}
