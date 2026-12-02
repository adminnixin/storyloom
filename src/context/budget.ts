/**
 * How many tokens the writer's context may use:
 *   the model's context window − the room for the chapter it writes − `context.reserveTokens`.
 * The reserve covers the prompt's own instructions and the chapter plan.
 */
import type { StoryloomConfig } from "../config/schema.ts";
import type { LengthUnit } from "../i18n/segment.ts";
import { resolveRoute } from "../llm/service.ts";

/** Rough tokens per word or per character of prose, when no output limit is set. */
const TOKENS_PER_UNIT: Readonly<Record<LengthUnit, number>> = { words: 1.4, characters: 1 };
/** Extra room for the output, so a long chapter is not cut off. */
const OUTPUT_MARGIN = 1.25;

export interface ContextBudget {
  provider: string;
  model: string;
  window: number;
  /**
   * False when the window is `context.defaultWindow` because neither `models.contextWindow`
   * nor the provider's `models` list gives one.
   */
  windowKnown: boolean;
  /** Tokens left for the chapter the model writes. */
  output: number;
  reserve: number;
  /** Tokens the context may use. */
  limit: number;
}

export interface BudgetInput {
  config: StoryloomConfig;
  /** The writer's route key (its agent's `route`). */
  route: string;
  /** The writer agent's own `maxOutputTokens`, if any. */
  agentMaxOutput?: number | undefined;
  /** The longest chapter the book allows, in `unit`. */
  chapterMax: number;
  unit: LengthUnit;
}

export function contextBudget(input: BudgetInput): ContextBudget {
  const { config } = input;
  const resolved = resolveRoute(config, input.route);
  const listed =
    (Object.hasOwn(config.models.contextWindow, resolved.model)
      ? config.models.contextWindow[resolved.model]
      : undefined) ??
    config.providers[resolved.providerName]?.models.find((m) => m.id === resolved.model)
      ?.contextWindow;
  const window = listed ?? config.context.defaultWindow;
  const output =
    resolved.route.maxOutputTokens ??
    input.agentMaxOutput ??
    resolved.fallback.maxOutputTokens ??
    Math.ceil(input.chapterMax * TOKENS_PER_UNIT[input.unit] * OUTPUT_MARGIN);
  const reserve = config.context.reserveTokens;
  return {
    provider: resolved.providerName,
    model: resolved.model,
    window,
    windowKnown: listed !== undefined,
    output,
    reserve,
    limit: Math.max(0, window - output - reserve),
  };
}
