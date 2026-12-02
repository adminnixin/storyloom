/**
 * Provider presets (`providers.yaml`): ready-made provider settings to copy into the config.
 * The project's own file wins over the shipped one, so authors can add presets.
 */
import path from "node:path";
import { z } from "zod";
import { readTextFileIfExists } from "../io/fs.ts";
import { packageDefaultsDir } from "../io/paths.ts";
import { capabilitiesSchema } from "./schema.ts";
import { parseYaml, type ValidationIssue } from "./yaml.ts";

export const PRESETS_FILE_NAME = "providers.yaml";

export const presetSchema = z.strictObject({
  label: z.string().min(1),
  baseURL: z.url({ protocol: /^https?$/u }),
  api: z.enum(["responses", "chat", "auto"]).default("auto"),
  apiKeyEnv: z.string().nullable().default(null),
  capabilities: capabilitiesSchema.optional(),
  /** Where to get an API key. */
  keyURL: z.url().optional(),
});

export const presetsFileSchema = z.strictObject({
  presets: z.record(z.string().regex(/^[\p{L}\p{N}_-]+$/u), presetSchema),
});

export type ProviderPreset = z.output<typeof presetSchema> & { id: string };

export type PresetsResult =
  | { ok: true; file: string; presets: ProviderPreset[] }
  | { ok: false; file: string; issues: ValidationIssue[] };

/** The presets of a project (its `providers.yaml`), or the shipped ones. */
export async function loadPresets(projectRoot?: string): Promise<PresetsResult> {
  const shipped = path.join(packageDefaultsDir, PRESETS_FILE_NAME);
  const own = projectRoot === undefined ? undefined : path.join(projectRoot, PRESETS_FILE_NAME);
  const ownText = own === undefined ? undefined : await readTextFileIfExists(own);
  const file = ownText !== undefined && own !== undefined ? own : shipped;
  const text = ownText ?? (await readTextFileIfExists(shipped)) ?? "presets: {}\n";
  const result = parseYaml(text, file, presetsFileSchema);
  if (!result.ok) return result;
  return {
    ok: true,
    file: result.file,
    presets: Object.entries(result.value.presets).map(([id, preset]) => ({ id, ...preset })),
  };
}
