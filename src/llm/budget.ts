import type { StoryloomConfig } from "../config/schema.ts";
import { createTokenEstimator, type TokenEstimator } from "../context/tokens.ts";
import { LLMError } from "./errors.ts";

export interface RequestBudget {
  window: number;
  reserve: number;
  defaultOutput: number;
  estimate: TokenEstimator;
}

export function requestBudget(
  config: StoryloomConfig,
  provider: string,
  model: string,
): RequestBudget {
  const listed =
    (Object.hasOwn(config.models.contextWindow, model)
      ? config.models.contextWindow[model]
      : undefined) ??
    config.providers[provider]?.models.find((entry) => entry.id === model)?.contextWindow;
  return {
    window: listed ?? config.context.defaultWindow,
    reserve: config.context.reserveTokens,
    defaultOutput: config.context.defaultOutputTokens,
    estimate: createTokenEstimator(config.context.charsPerToken),
  };
}

/** Count the final wire body, including tool schemas, native history and vendor additions. */
export function assertRequestBudget(body: unknown, output: number, budget: RequestBudget): void {
  const input = budget.estimate(JSON.stringify(body));
  if (input + output + budget.reserve > budget.window)
    throw new LLMError(
      "context_limit",
      `estimated input ${input} + output ${output} + reserve ${budget.reserve} > context ${budget.window}`,
    );
}
