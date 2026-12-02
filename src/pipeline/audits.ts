import path from "node:path";
import { parse as parseYamlValue } from "yaml";
import { z } from "zod";
import { checkSettingsSchema, type CheckSettings } from "../audit/settings.ts";
import { formatIssue, parseYaml } from "../config/yaml.ts";
import { t } from "../i18n/index.ts";
import { listFileNames, pathExists, readTextFile } from "../io/fs.ts";
import { packageDefaultsDir } from "../io/paths.ts";
import { PipelineError } from "./definition.ts";
import type { AuditDimension } from "./types.ts";

const auditsFileSchema = z.strictObject({
  dimensions: z
    .array(z.strictObject({ id: z.string().min(1), description: z.string().min(1) }))
    .default([]),
  /** Settings of the code checks (see src/audit/settings.ts). */
  checks: checkSettingsSchema.optional(),
});

export interface AuditSettings {
  dimensions: AuditDimension[];
  checks: CheckSettings;
}

/**
 * The dimensions the auditor checks: every *.yaml in the project's audits/ folder (or the
 * shipped defaults), in name order. A later file can redefine an id.
 */
export async function loadDimensions(
  projectRoot: string,
  defaultsDir: string = packageDefaultsDir,
): Promise<AuditDimension[]> {
  return (await loadAuditSettings(projectRoot, defaultsDir)).dimensions;
}

/**
 * Dimensions and code-check settings from every *.yaml in audits/. For the checks, a later
 * file changes only the fields it names, so a small file can turn one check off.
 */
export async function loadAuditSettings(
  projectRoot: string,
  defaultsDir: string = packageDefaultsDir,
): Promise<AuditSettings> {
  const projectDir = path.join(projectRoot, "audits");
  const dir = (await pathExists(projectDir)) ? projectDir : path.join(defaultsDir, "audits");
  const byId = new Map<string, AuditDimension>();
  const checks: Record<string, Record<string, unknown>> = {};
  for (const name of await listFileNames(dir)) {
    if (!/\.ya?ml$/u.test(name)) continue;
    const file = path.join(dir, name);
    const text = await readTextFile(file);
    const parsed = parseYaml(text, file, auditsFileSchema);
    if (!parsed.ok)
      throw new PipelineError([
        t("pipeline.error.invalid", { file }),
        ...parsed.issues.map((issue) => `  ${formatIssue(issue, file)}`),
      ]);
    for (const dimension of parsed.value.dimensions) byId.set(dimension.id, dimension);
    // Merge what the file itself says, not the defaults the schema filled in.
    const raw = parseYamlValue(text) as {
      checks?: Record<string, Record<string, unknown>>;
    } | null;
    for (const [id, fields] of Object.entries(raw?.checks ?? {}))
      checks[id] = { ...checks[id], ...fields };
  }
  return { dimensions: [...byId.values()], checks: checkSettingsSchema.parse(checks) };
}
