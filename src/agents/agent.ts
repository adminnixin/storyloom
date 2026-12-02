/**
 * Agents are plain files: `agents/<id>.md` = YAML front matter + a prompt template.
 * The template is split at a line `<!-- user -->`: the part before is the system prompt,
 * the part after is the user message. Other `<!-- … -->` comments are notes for prompt
 * authors and are never sent.
 */
import path from "node:path";
import { splitFrontMatter } from "../config/front-matter.ts";
import { z } from "zod";
import { formatIssue, parseYaml } from "../config/yaml.ts";
import { t, type MessageVars } from "../i18n/index.ts";
import { pathExists, readTextFile } from "../io/fs.ts";
import { packageDefaultsDir } from "../io/paths.ts";
import { isOutputSchemaName, type OutputSchemaName } from "./schemas.ts";
import { renderTemplate, TemplateError } from "./template.ts";

export const agentFrontMatterSchema = z.strictObject({
  id: z.string().min(1),
  /** Key in models.routes; defaults to the agent id. */
  route: z.string().min(1).optional(),
  /** `text`, or `json:<SchemaName>` (ChapterIntent, AuditReport, ObserverOutput, ArchitectOutput). */
  output: z.string().default("text"),
  /** The route's temperature wins if both are set. */
  temperature: z.number().min(0).optional(),
  maxOutputTokens: z.int().min(1).optional(),
  reasoningEffort: z.string().min(1).optional(),
  /** Stream the reply (helps long chapters with slow servers). */
  stream: z.boolean().default(false),
  description: z.string().optional(),
});

export type AgentOutput = { kind: "text" } | { kind: "json"; schema: OutputSchemaName };

export interface AgentDefinition {
  id: string;
  route: string;
  output: AgentOutput;
  temperature?: number;
  maxOutputTokens?: number;
  reasoningEffort?: string;
  stream: boolean;
  file: string;
  system: string | undefined;
  user: string;
}

/** Where to look for agent files, in order. */
export interface AgentSearch {
  bookDir?: string | undefined;
  projectRoot?: string | undefined;
  promptsLocale: string;
  defaultsDir?: string;
}

/** An agent file that is missing or broken. `lines` are in the UI language. */
export class AgentError extends Error {
  readonly lines: string[];

  constructor(lines: string[]) {
    super(lines.join("\n"));
    this.name = "AgentError";
    this.lines = lines;
  }
}

const USER_MARKER = /^[ \t]*<!--\s*user\s*-->[ \t]*$/imu;
const COMMENT = /<!--[\s\S]*?-->/gu;

/** books/<id>/agents → project agents → defaults/agents/<prompts.locale> → defaults/agents. */
export function agentDirs(search: AgentSearch): string[] {
  const defaults = path.join(search.defaultsDir ?? packageDefaultsDir, "agents");
  return [
    ...(search.bookDir ? [path.join(search.bookDir, "agents")] : []),
    ...(search.projectRoot ? [path.join(search.projectRoot, "agents")] : []),
    path.join(defaults, search.promptsLocale),
    defaults,
  ];
}

export async function loadAgent(id: string, search: AgentSearch): Promise<AgentDefinition> {
  const dirs = agentDirs(search);
  for (const dir of dirs) {
    const file = path.join(dir, `${id}.md`);
    if (await pathExists(file)) return parseAgent(await readTextFile(file), file, id);
  }
  throw new AgentError([t("agent.error.notFound", { id, dirs: dirs.join(", ") })]);
}

export function parseAgent(text: string, file: string, expectedId?: string): AgentDefinition {
  const parsed = splitFrontMatter(text);
  const front = parseYaml(parsed.matter || "{}", file, agentFrontMatterSchema);
  if (!front.ok)
    throw new AgentError([
      t("agent.error.invalid", { file }),
      // The raw front matter keeps the newline after the opening "---", so lines match the file.
      ...front.issues.map((issue) => `  ${formatIssue(issue, file)}`),
    ]);
  const meta = front.value;
  if (expectedId !== undefined && meta.id !== expectedId)
    throw new AgentError([
      t("agent.error.idMismatch", { file, id: meta.id, expected: expectedId }),
    ]);

  const output = parseOutput(meta.output);
  if (!output) throw new AgentError([t("agent.error.badOutput", { file, output: meta.output })]);

  const match = USER_MARKER.exec(parsed.content);
  const system = match ? parsed.content.slice(0, match.index) : undefined;
  const user = match ? parsed.content.slice(match.index + match[0].length) : parsed.content;
  return {
    id: meta.id,
    route: meta.route ?? meta.id,
    output,
    ...(meta.temperature === undefined ? {} : { temperature: meta.temperature }),
    ...(meta.maxOutputTokens === undefined ? {} : { maxOutputTokens: meta.maxOutputTokens }),
    ...(meta.reasoningEffort === undefined ? {} : { reasoningEffort: meta.reasoningEffort }),
    stream: meta.stream,
    file,
    system: system === undefined ? undefined : clean(system),
    user: clean(user),
  };
}

function parseOutput(value: string): AgentOutput | undefined {
  if (value === "text") return { kind: "text" };
  const name = /^json:(\w+)$/u.exec(value)?.[1];
  return name !== undefined && isOutputSchemaName(name)
    ? { kind: "json", schema: name }
    : undefined;
}

/** Removes author comments and squeezes the blank lines they leave. */
function clean(template: string): string {
  return template
    .replace(COMMENT, "")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

export interface RenderedPrompt {
  system: string | undefined;
  user: string;
}

/** Fills an agent's templates. A missing variable is an error that names the file. */
export function renderAgent(
  agent: AgentDefinition,
  vars: Readonly<Record<string, unknown>>,
): RenderedPrompt {
  try {
    return {
      system: agent.system === undefined ? undefined : tidy(renderTemplate(agent.system, vars)),
      user: tidy(renderTemplate(agent.user, vars)),
    };
  } catch (error) {
    if (error instanceof TemplateError) {
      const detail: MessageVars = { name: error.variable };
      throw new AgentError([
        t("agent.error.template", { file: agent.file }),
        `  ${t(error.messageKey, detail)}`,
      ]);
    }
    throw error;
  }
}

/** Empty optional sections leave runs of blank lines; keep at most one. */
function tidy(text: string): string {
  return text
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

/** "Japanese" for "ja" in an English prompt pack, "日本語" in a Japanese one. */
export function languageName(tag: string, promptsLocale: string): string {
  try {
    return new Intl.DisplayNames([promptsLocale], { type: "language" }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}
