/**
 * The chapter pipeline, from pipeline.yaml: a list of steps. An `agent:` step runs an agent;
 * a `run:` step runs a registered code step. `when:` names a registered condition,
 * `with:` adds registered code checks, `onFail:` names a code step to run when this step
 * fails, and `loop:` jumps back after the step ran (at most `max` times).
 */
import path from "node:path";
import { z } from "zod";
import type { StoryloomConfig } from "../config/schema.ts";
import { formatIssue, parseYaml } from "../config/yaml.ts";
import { t } from "../i18n/index.ts";
import { pathExists, readTextFile } from "../io/fs.ts";
import { packageDefaultsDir } from "../io/paths.ts";
import type { Registry } from "./types.ts";

export const pipelineStepSchema = z
  .strictObject({
    id: z.string().min(1),
    agent: z.string().min(1).optional(),
    run: z.string().min(1).optional(),
    when: z.string().min(1).optional(),
    onFail: z.string().min(1).optional(),
    with: z.array(z.string().min(1)).default([]),
    loop: z.strictObject({ backTo: z.string().min(1), max: z.int().min(0).optional() }).optional(),
  })
  .refine((step) => (step.agent === undefined) !== (step.run === undefined), {
    params: { i18nKey: "pipeline.error.agentOrRun" },
  });

export const pipelineSchema = z.strictObject({ steps: z.array(pipelineStepSchema).min(1) });

export type PipelineStep = z.output<typeof pipelineStepSchema>;

/** A pipeline file that cannot be used. `lines` are in the UI language. */
export class PipelineError extends Error {
  readonly lines: string[];

  constructor(lines: string[]) {
    super(lines.join("\n"));
    this.name = "PipelineError";
    this.lines = lines;
  }
}

/** The project's pipeline file (pipeline.file in the config), or the shipped default. */
export async function loadPipeline(
  projectRoot: string,
  config: StoryloomConfig,
  registry: Registry,
  defaultsDir: string = packageDefaultsDir,
): Promise<PipelineStep[]> {
  const projectFile = path.resolve(projectRoot, config.pipeline.file);
  const file = (await pathExists(projectFile))
    ? projectFile
    : path.join(defaultsDir, "pipeline.yaml");
  const parsed = parseYaml(await readTextFile(file), file, pipelineSchema);
  if (!parsed.ok)
    throw new PipelineError([
      t("pipeline.error.invalid", { file }),
      ...parsed.issues.map((issue) => `  ${formatIssue(issue, file)}`),
    ]);
  const problems = checkPipeline(parsed.value.steps, registry);
  if (problems.length > 0)
    throw new PipelineError([
      t("pipeline.error.invalid", { file }),
      ...problems.map((line) => `  ${line}`),
    ]);
  return parsed.value.steps;
}

/** Problems that the schema cannot see: names that are not registered, bad loop targets. */
export function checkPipeline(steps: readonly PipelineStep[], registry: Registry): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  steps.forEach((step, index) => {
    if (ids.has(step.id)) problems.push(t("pipeline.error.duplicateId", { id: step.id }));
    ids.add(step.id);
    if (step.run !== undefined && !registry.steps.has(step.run))
      problems.push(
        t("pipeline.error.unknownRun", {
          id: step.id,
          name: step.run,
          known: [...registry.steps.keys()].join(", "),
        }),
      );
    if (step.onFail !== undefined && !registry.steps.has(step.onFail))
      problems.push(
        t("pipeline.error.unknownRun", {
          id: step.id,
          name: step.onFail,
          known: [...registry.steps.keys()].join(", "),
        }),
      );
    if (step.when !== undefined && !registry.predicates.has(step.when))
      problems.push(
        t("pipeline.error.unknownWhen", {
          id: step.id,
          name: step.when,
          known: [...registry.predicates.keys()].join(", "),
        }),
      );
    for (const check of step.with)
      if (!registry.checks.has(check))
        problems.push(
          t("pipeline.error.unknownCheck", {
            id: step.id,
            name: check,
            known: [...registry.checks.keys()].join(", "),
          }),
        );
    if (step.loop) {
      const target = steps.findIndex((other) => other.id === step.loop?.backTo);
      if (target === -1 || target >= index)
        problems.push(t("pipeline.error.badLoop", { id: step.id, target: step.loop.backTo }));
    }
  });
  return problems;
}
