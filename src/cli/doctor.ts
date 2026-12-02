import type { Command } from "commander";
import { loadLLMPrompts } from "../agents/prompts.ts";
import { isEnvSet, loadProjectEnv } from "../config/env.ts";
import {
  findProjectRoot,
  formatConfigIssue,
  loadConfig,
  type ConfigIssue,
} from "../config/load.ts";
import { t } from "../i18n/index.ts";
import { loadCapabilityStore } from "../io/capability-cache.ts";
import { CONFIG_FILE_NAME } from "../io/paths.ts";
import type { FetchLike } from "../llm/client.ts";
import { LLMError, type LLMErrorKind } from "../llm/errors.ts";
import { probeProvider, type ProbeOutcome } from "../llm/probe.ts";
import { createModelClientFactory } from "../llm/service.ts";
import { probeModelFor } from "../config/manage.ts";
import type { ApiKind, Warn } from "../llm/types.ts";
import {
  describeLLMError,
  getGlobalOptions,
  printErrorLines,
  printJson,
  printLines,
} from "./output.ts";

export type KeyStatus = "set" | "missing" | "notNeeded";

export type ProbeSummary =
  | { status: "ok"; api: ApiKind; results: ProbeOutcome[] }
  | { status: "skipped"; reason: "disabled" | "noModel" | "placeholderModel" | "missingKey" }
  | { status: "failed"; error: { kind: LLMErrorKind; message: string } };

export interface ProviderReport {
  name: string;
  baseURL: string;
  api: string;
  apiKeyEnv: string | null;
  key: KeyStatus;
  /** The model used to probe: from models.default or the first route using this provider. */
  model: string | null;
  probe: ProbeSummary;
}

export type DoctorReport =
  | { ok: false; root: string; configFile: string; issues: ConfigIssue[] }
  | {
      ok: true;
      root: string;
      configFile: string;
      providers: ProviderReport[];
      warnings: number;
      /** Set when probe results were saved. */
      cacheFile?: string;
    };

export interface DoctorOptions {
  env?: NodeJS.ProcessEnv;
  /** Live probes; on by default. */
  probe?: boolean;
  fetch?: FetchLike;
  onProbeStart?: (provider: string, model: string) => void;
  warn?: Warn;
}

/** Shipped placeholders look like "<model-name>". */
const PLACEHOLDER_MODEL = /^<[^>]*>$/u;

/** Checks the config, each provider's key, and (with probes) what each provider supports. */
export async function runDoctor(root: string, options: DoctorOptions = {}): Promise<DoctorReport> {
  const loaded = await loadConfig(root);
  if (!loaded.ok) return { ok: false, root, configFile: loaded.file, issues: loaded.issues };
  const { config } = loaded;

  const env = await loadProjectEnv(root, options.env ?? process.env);
  const probing = options.probe ?? true;
  const prompts = probing ? await loadLLMPrompts(root) : undefined;
  const store = probing ? await loadCapabilityStore(root) : undefined;
  const clientFor =
    prompts && store
      ? createModelClientFactory({
          config,
          env,
          prompts,
          store,
          ...(options.warn ? { warn: options.warn } : {}),
          ...(options.fetch ? { fetch: options.fetch } : {}),
        })
      : undefined;

  const providers: ProviderReport[] = [];
  for (const [name, provider] of Object.entries(config.providers)) {
    if (!provider.enabled) continue;
    const { apiKeyEnv } = provider;
    const key: KeyStatus =
      apiKeyEnv === null ? "notNeeded" : isEnvSet(env, apiKeyEnv) ? "set" : "missing";
    const model = probeModelFor(config, name);

    let probe: ProbeSummary;
    if (!clientFor || !prompts || !store) probe = { status: "skipped", reason: "disabled" };
    else if (key === "missing") probe = { status: "skipped", reason: "missingKey" };
    else if (model === null) probe = { status: "skipped", reason: "noModel" };
    else if (PLACEHOLDER_MODEL.test(model))
      probe = { status: "skipped", reason: "placeholderModel" };
    else {
      options.onProbeStart?.(name, model);
      try {
        const report = await probeProvider(clientFor(name, model), provider, prompts, store);
        probe = { status: "ok", api: report.api, results: report.results };
      } catch (error) {
        const failure =
          error instanceof LLMError
            ? error
            : new LLMError("unknown", String(error), { cause: error });
        probe = { status: "failed", error: { kind: failure.kind, message: failure.message } };
      }
    }
    providers.push({
      name,
      baseURL: provider.baseURL,
      api: provider.api,
      apiKeyEnv,
      key,
      model,
      probe,
    });
  }

  const warnings = providers.filter(
    (provider) =>
      provider.key === "missing" ||
      provider.probe.status === "failed" ||
      (provider.probe.status === "skipped" && provider.probe.reason === "placeholderModel"),
  ).length;
  const probed = providers.some((provider) => provider.probe.status === "ok");
  return {
    ok: true,
    root,
    configFile: loaded.file,
    providers,
    warnings,
    ...(probed && store ? { cacheFile: store.file } : {}),
  };
}

export function registerDoctor(program: Command): void {
  program
    .command("doctor")
    .description(t("cli.doctor.description"))
    .option("--no-probe", t("cli.doctor.option.noProbe"))
    .action(async (options: { probe?: boolean }, command: Command) => {
      const json = getGlobalOptions(command).json;
      const root = await findProjectRoot(process.cwd());
      if (root === undefined) {
        const message = t("cli.error.noProject", { file: CONFIG_FILE_NAME, dir: process.cwd() });
        if (json) printJson({ ok: false, command: "doctor", error: message });
        else printErrorLines([message]);
        process.exitCode = 1;
        return;
      }

      const report = await runDoctor(root, {
        probe: options.probe !== false,
        warn: (key, vars) => printErrorLines([t(key, vars)]),
        ...(json
          ? {}
          : {
              onProbeStart: (name: string, model: string) =>
                printErrorLines([t("cli.doctor.probing", { name, model })]),
            }),
      });
      if (!report.ok) process.exitCode = 1;
      if (json) {
        printJson({ command: "doctor", ...withMessages(report) });
        return;
      }
      printLines(renderDoctor(report, options.probe !== false));
    });
}

function withMessages(report: DoctorReport): DoctorReport {
  if (report.ok) return report;
  const issues = report.issues.map((issue) => ({
    ...issue,
    message: formatConfigIssue(issue, report.configFile),
  }));
  return { ...report, issues };
}

function renderDoctor(report: DoctorReport, probing: boolean): string[] {
  const lines = [t("cli.doctor.title"), t("cli.doctor.configPath", { file: report.configFile })];
  if (!report.ok) {
    lines.push(t("cli.doctor.configInvalid", { count: report.issues.length }));
    lines.push(...report.issues.map((issue) => `  ${formatConfigIssue(issue, report.configFile)}`));
    return lines;
  }

  lines.push(t("cli.doctor.configOk"), "", t("cli.doctor.providers"));
  for (const provider of report.providers) {
    const { name, baseURL, api } = provider;
    lines.push(`  ${t("cli.doctor.provider", { name, baseURL, api })}`);
    lines.push(`    ${keyLine(provider)}`);
    lines.push(...probeLines(provider).map((line) => `    ${line}`));
  }
  lines.push("");
  if (!probing) lines.push(t("cli.doctor.probesSkipped"));
  if (report.cacheFile) lines.push(t("cli.doctor.cacheWritten", { file: report.cacheFile }));
  lines.push(
    report.warnings === 0
      ? t("cli.doctor.summaryOk")
      : t("cli.doctor.summaryWarnings", { count: report.warnings }),
  );
  return lines;
}

function keyLine(provider: ProviderReport): string {
  switch (provider.key) {
    case "set":
      return t("cli.doctor.key.set", { env: provider.apiKeyEnv ?? "" });
    case "missing":
      return t("cli.doctor.key.missing", { env: provider.apiKeyEnv ?? "" });
    case "notNeeded":
      return t("cli.doctor.key.notNeeded");
  }
}

function probeLines(provider: ProviderReport): string[] {
  const { probe } = provider;
  const model = provider.model ?? "";
  switch (probe.status) {
    case "skipped":
      return probe.reason === "disabled"
        ? []
        : [t(`cli.doctor.probe.skipped.${probe.reason}`, { model })];
    case "failed":
      return [
        t("cli.doctor.probe.failed", {
          message: describeLLMError({ ...probe.error, provider: provider.name }),
        }),
      ];
    case "ok":
      return [
        t("cli.doctor.probe.header", { model, api: probe.api }),
        ...probe.results.map(
          (result) =>
            `  ${t("cli.doctor.probe.line", {
              name: t(`cli.doctor.probe.name.${result.name}`),
              value: probeValue(result.value),
            })}`,
        ),
      ];
  }
}

function probeValue(value: boolean | string): string {
  if (value === true) return t("cli.doctor.probe.yes");
  if (value === false) return t("cli.doctor.probe.no");
  if (value === "error") return t("cli.doctor.probe.unknown");
  return value;
}
