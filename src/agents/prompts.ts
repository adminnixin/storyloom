import path from "node:path";
import { z } from "zod";
import { formatIssue, parseYaml } from "../config/yaml.ts";
import { readTextFile, readTextFileIfExists } from "../io/fs.ts";
import { packageDefaultsDir } from "../io/paths.ts";

export const LLM_PROMPTS_FILE = path.join("prompts", "llm.yaml");

const text = z.string().min(1);

export const llmPromptsSchema = z.strictObject({
  continue: text,
  jsonInstructions: text,
  jsonRepair: text,
  probeText: text,
  probeJson: text,
  probeTools: text,
});

/** The LLM layer's own prompt templates (see defaults/prompts/llm.yaml). */
export type LLMPrompts = z.output<typeof llmPromptsSchema>;

/** A broken prompts file. `lines` are already in the UI language, one per problem. */
export class PromptFileError extends Error {
  readonly lines: string[];

  constructor(lines: string[]) {
    super(lines.join("\n"));
    this.name = "PromptFileError";
    this.lines = lines;
  }
}

/**
 * Loads the shipped prompts, then lets the project's `prompts/llm.yaml` replace single entries.
 */
export async function loadLLMPrompts(
  projectRoot: string | undefined,
  defaultsDir: string = packageDefaultsDir,
): Promise<LLMPrompts> {
  const defaultsFile = path.join(defaultsDir, LLM_PROMPTS_FILE);
  const base = parseOrThrow(await readTextFile(defaultsFile), defaultsFile, llmPromptsSchema);
  if (projectRoot === undefined) return base;

  const projectFile = path.join(projectRoot, LLM_PROMPTS_FILE);
  const projectText = await readTextFileIfExists(projectFile);
  if (projectText === undefined) return base;
  return { ...base, ...parseOrThrow(projectText, projectFile, llmPromptsSchema.partial()) };
}

function parseOrThrow<S extends z.ZodType>(text: string, file: string, schema: S): z.output<S> {
  const result = parseYaml(text, file, schema);
  if (result.ok) return result.value;
  throw new PromptFileError(result.issues.map((issue) => formatIssue(issue, file)));
}
