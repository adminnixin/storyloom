import { z } from "zod";
import { SCRIPT_GROUPS } from "../context/tokens.ts";
import { canonicalizeLocale } from "../i18n/locale.ts";

const ENV_VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

/** YAML reads a section that holds only comments (`routes:`) as null; treat that as "not set". */
function emptyAsMissing<T extends z.ZodType>(schema: T) {
  return z.preprocess((value) => (value === null ? undefined : value), schema);
}

const localeTag = z.string().refine((value) => canonicalizeLocale(value) !== undefined, {
  params: { i18nKey: "config.error.invalidLocale" },
});

const envVarName = z.string().refine((value) => ENV_VAR_NAME.test(value), {
  params: { i18nKey: "config.error.invalidEnvName" },
});

/** Overrides for what a provider supports. Unset values are detected by `doctor` (M1). */
export const capabilitiesSchema = z.strictObject({
  jsonSchema: z.boolean().optional(),
  jsonObject: z.boolean().optional(),
  streaming: z.boolean().optional(),
  temperature: z.boolean().optional(),
  reasoningEffort: z.boolean().optional(),
  store: z.boolean().optional(),
  tools: z.boolean().optional(),
  /** Chat only: ask for token usage at the end of a stream (`stream_options.include_usage`). */
  streamUsage: z.boolean().optional(),
  maxTokensParam: z.enum(["max_completion_tokens", "max_tokens"]).optional(),
  systemRole: z.enum(["system", "developer"]).optional(),
});

export const timeoutsSchema = z.strictObject({
  /** Whole request when not streaming. Long chapters take a while. */
  requestMs: z.int().min(1).default(600_000),
  /** Streaming: how long to wait for the first piece of text (reasoning models think first). */
  firstTokenMs: z.int().min(1).default(180_000),
  /** Streaming: the longest allowed silence after text has started. */
  idleMs: z.int().min(1).default(60_000),
});

/** A model saved in a provider's list: just its id, or the id with a label and window. */
const providerModelObject = z.strictObject({
  id: z.string().min(1),
  /** A friendlier name to show in lists. */
  label: z.string().min(1).optional(),
  /** The model's context window in tokens, used by the token budget. */
  contextWindow: z.int().min(1).optional(),
});

export const providerModelSchema = z.union([
  z
    .string()
    .min(1)
    .transform((id): z.output<typeof providerModelObject> => ({ id })),
  providerModelObject,
]);

export const providerSchema = z.strictObject({
  /** A name to show instead of the provider's key, e.g. "DeepSeek". */
  label: z.string().min(1).optional(),
  /** Turned off, a provider keeps its settings but no agent may use it. */
  enabled: z.boolean().default(true),
  baseURL: z.url({ protocol: /^https?$/u }),
  /** Name of the environment variable that holds the key; null when no key is needed. */
  apiKeyEnv: envVarName.nullable().default(null),
  api: z.enum(["responses", "chat", "auto"]).default("auto"),
  maxConcurrent: z.int().min(1).default(2),
  /** Retries for rate limits, server errors, timeouts and dropped streams. */
  maxRetries: z.int().min(0).default(3),
  timeouts: emptyAsMissing(timeoutsSchema.prefault({})),
  capabilities: emptyAsMissing(capabilitiesSchema.default({})),
  /** Merged into every request to this provider, for vendor-specific options. */
  extraBody: emptyAsMissing(z.record(z.string(), z.unknown()).default({})),
  /** The models you picked for this provider; pickers in the CLI and the app list these. */
  models: emptyAsMissing(z.array(providerModelSchema).default([])),
});

const modelSettings = {
  temperature: z.number().min(0).optional(),
  reasoningEffort: z.string().min(1).optional(),
  maxOutputTokens: z.int().min(1).optional(),
};

export const defaultModelSchema = z.strictObject({
  provider: z.string().min(1),
  model: z.string().min(1),
  ...modelSettings,
});

/** A per-agent route. Anything it leaves unset comes from `models.default`. */
export const modelRouteSchema = z.strictObject({
  provider: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  ...modelSettings,
});

export const modelsSchema = z.strictObject({
  default: defaultModelSchema,
  routes: emptyAsMissing(z.record(z.string(), modelRouteSchema).default({})),
  /** Context window size per model name, used by the token budget. */
  contextWindow: emptyAsMissing(z.record(z.string(), z.int().min(1)).default({})),
});

/** Field types for project-defined fact types. */
export const customFieldTypeSchema = z.enum(["text", "number", "boolean", "list"]);

export const customTypeSchema = z.strictObject({
  description: z.string().nullable().default(null),
  fields: z.record(z.string(), customFieldTypeSchema),
});

export const stateConfigSchema = z.strictObject({
  /** Extra fact types to track, e.g. `spell: { fields: { cost: number, school: text } }`. */
  customTypes: emptyAsMissing(z.record(z.string(), customTypeSchema).default({})),
});

export const memoryConfigSchema = z.strictObject({
  /** Length of the passages that past chapters are cut into, per length unit. */
  chunkLength: emptyAsMissing(
    z
      .strictObject({
        words: z.int().min(20).default(250),
        characters: z.int().min(20).default(500),
      })
      .prefault({}),
  ),
  /** How many past passages to recall for a chapter, at most. */
  passages: z.int().min(0).default(6),
  /** How many state facts (events, knowledge, notes, rules) to recall, at most. */
  facts: z.int().min(0).default(12),
  /** Chapters per arc: every this many chapters, an arc summary is written. */
  arcLength: z.int().min(1).default(10),
});

export const contextConfigSchema = z.strictObject({
  /** Output cap for requests whose route and agent do not set one. */
  defaultOutputTokens: z.int().min(1).default(4096),
  /** Tokens kept free for the prompt's own instructions and the chapter plan. */
  reserveTokens: z.int().min(0).default(2000),
  /** The context window to assume for a model that `models.contextWindow` does not list. */
  defaultWindow: z.int().min(1000).default(32_000),
  /** Average characters per token, by script, for the token estimate. */
  charsPerToken: emptyAsMissing(
    z.partialRecord(z.enum(SCRIPT_GROUPS), z.number().positive()).default({}),
  ),
});

export const configSchema = z
  .strictObject({
    ui: emptyAsMissing(
      z
        .strictObject({
          locale: z
            .string()
            .refine((value) => value === "auto" || canonicalizeLocale(value) !== undefined, {
              params: { i18nKey: "config.error.invalidLocale" },
            })
            .default("auto"),
        })
        .prefault({}),
    ),
    prompts: emptyAsMissing(z.strictObject({ locale: localeTag.default("en") }).prefault({})),
    privacy: emptyAsMissing(z.strictObject({ store: z.boolean().default(false) }).prefault({})),
    plugins: emptyAsMissing(z.strictObject({ enabled: z.boolean().default(false) }).prefault({})),
    state: emptyAsMissing(stateConfigSchema.prefault({})),
    memory: emptyAsMissing(memoryConfigSchema.prefault({})),
    context: emptyAsMissing(contextConfigSchema.prefault({})),
    providers: z.record(z.string(), providerSchema),
    models: modelsSchema,
    pipeline: emptyAsMissing(
      z
        .strictObject({
          file: z.string().min(1).default("pipeline.yaml"),
          maxRevisions: z.int().min(0).default(1),
          requireEvidence: z.boolean().default(true),
          /** Blocking issues need author acceptance by default; required dimensions cannot be waived. */
          blockingIssues: z
            .enum(["require-approval", "reject", "allow"])
            .default("require-approval"),
          requiredAuditDimensions: z.array(z.string().min(1)).default([]),
        })
        .prefault({}),
    ),
    /** `storyloom ask`: how many tool rounds one question may take, how long a tool reply is. */
    ask: emptyAsMissing(
      z
        .strictObject({
          maxSteps: z.int().min(1).max(50).default(8),
          maxToolOutput: z.int().min(500).default(12_000),
        })
        .prefault({}),
    ),
  })
  .superRefine((config, ctx) => {
    const checkProvider = (provider: string | undefined, path: string[]): void => {
      if (provider === undefined) return;
      if (!Object.hasOwn(config.providers, provider)) {
        ctx.addIssue({
          code: "custom",
          path,
          params: { i18nKey: "config.error.unknownProvider", provider },
        });
      } else if (config.providers[provider]?.enabled === false) {
        ctx.addIssue({
          code: "custom",
          path,
          params: { i18nKey: "config.error.disabledProvider", provider },
        });
      }
    };
    checkProvider(config.models.default.provider, ["models", "default", "provider"]);
    for (const [name, route] of Object.entries(config.models.routes)) {
      checkProvider(route.provider, ["models", "routes", name, "provider"]);
    }
  });

export type StoryloomConfig = z.output<typeof configSchema>;
export type ProviderConfig = z.output<typeof providerSchema>;
export type ProviderCapabilities = z.output<typeof capabilitiesSchema>;
export type ProviderModel = z.output<typeof providerModelSchema>;
export type ModelRoute = z.output<typeof modelRouteSchema>;
export type MemoryConfig = z.output<typeof memoryConfigSchema>;
export type CustomFieldType = z.output<typeof customFieldTypeSchema>;
export type CustomTypeConfig = z.output<typeof customTypeSchema>;
