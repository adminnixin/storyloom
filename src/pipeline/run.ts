/**
 * One chapter's run, kept in `runs/<n>/`. Every artifact is a file the author can open:
 *   run.json        where the run is, what happened, token usage
 *   intent.json/.md the planner's plan
 *   context.json    exactly what the composer gave the writer
 *   draft-<k>.md    every version of the chapter
 *   audit-<k>.json  every audit, with the code checks merged in
 *   delta.json      the observer's state changes
 *   trace.jsonl     every LLM call
 * Because everything is on disk, a stopped run continues where it stopped.
 */
import path from "node:path";
import { z } from "zod";
import {
  auditReportSchema,
  chapterIntentSchema,
  type AuditReport,
  type ChapterIntent,
} from "../agents/schemas.ts";
import { runDir, type BookPaths } from "../book/paths.ts";
import { t, type MessageVars } from "../i18n/index.ts";
import { pathExists, readTextFile, readTextFileIfExists, writeFileAtomic } from "../io/fs.ts";
import { contentHash } from "../io/hash.ts";
import type { ComposedContext } from "../context/compose.ts";
import { stateDeltaSchema, type DeltaOperation, type StateDelta } from "../state/delta.ts";
import type { StateIssue } from "../state/issues.ts";

const messageVars = z.record(z.string(), z.union([z.string(), z.number()]));

const issueSchema = z.object({
  severity: z.enum(["error", "warning"]),
  messageKey: z.string(),
  vars: messageVars,
  op: z.int().optional(),
  evidence: z.string().optional(),
});

export const RUN_STATUSES = [
  "running",
  "awaiting-approval",
  /** Copilot mode: waiting for the author to write the chapter. */
  "awaiting-author",
  "failed",
  "committed",
  "done",
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const runManifestSchema = z.object({
  version: z.literal(1),
  chapter: z.int().min(0),
  mode: z.enum(["autonomous", "assisted", "copilot", "import"]).nullable().default(null),
  importId: z.string().nullable().default(null),
  draftHash: z.string().nullable().default(null),
  sourceHash: z.string().nullable().default(null),
  approvedHash: z.string().nullable().default(null),
  recheck: z.boolean().default(false),
  qualityDecision: z
    .object({
      draftHash: z.string().nullable(),
      requireEvidence: z.boolean(),
      blockingIssues: z.enum(["require-approval", "reject", "allow"]),
      requiredAuditDimensions: z.array(z.string()),
      blockingCount: z.int().min(0),
      approved: z.boolean(),
    })
    .nullable()
    .default(null),
  status: z.enum(RUN_STATUSES),
  /** Index of the next pipeline step to run. */
  cursor: z.int().min(0),
  drafts: z.array(z.string()),
  draftCount: z.int().min(0),
  audits: z.array(z.string()),
  auditCount: z.int().min(0),
  hasIntent: z.boolean(),
  hasContext: z.boolean(),
  hasDelta: z.boolean(),
  settle: z.object({ ok: z.boolean(), issues: z.array(issueSchema) }).nullable(),
  /** Notes from the author: --note, and notes given when rejecting a chapter. */
  notes: z.array(z.string()),
  /** Problems the observer must fix on its next try. */
  feedback: z.array(z.string()),
  /** How often each looping step has run. */
  loops: z.record(z.string(), z.int()),
  observerRetries: z.int().min(0),
  /** Summaries made by the summarize steps, written to the state by the commit. */
  summaries: z
    .object({
      chapter: z.string().nullable(),
      arc: z
        .object({ title: z.string().nullable(), summary: z.string(), book: z.string() })
        .nullable(),
    })
    .default({ chapter: null, arc: null }),
  length: z
    .object({ value: z.int(), unit: z.enum(["words", "characters"]), min: z.int(), max: z.int() })
    .nullable(),
  usage: z.object({ input: z.int(), output: z.int() }),
  history: z.array(z.object({ step: z.string(), outcome: z.string(), at: z.string() })),
  error: z.object({ messageKey: z.string(), vars: messageVars }).nullable(),
  startedAt: z.string(),
  updatedAt: z.string(),
});

export type RunManifest = z.output<typeof runManifestSchema>;

/** What a pipeline step produced; used to forget the right things on a restart. */
export type ArtifactKind =
  "intent" | "context" | "drafts" | "audits" | "delta" | "settle" | "summary" | "arc";

/** A run folder that cannot be read. */
export class RunFileError extends Error {
  readonly file: string;

  constructor(file: string, detail: string) {
    super(`${file}: ${detail}`);
    this.name = "RunFileError";
    this.file = file;
  }
}

export class Run {
  readonly dir: string;
  readonly chapter: number;
  manifest: RunManifest;
  intent: ChapterIntent | undefined;
  context: ComposedContext | undefined;
  drafts: string[] = [];
  audits: AuditReport[] = [];
  delta: StateDelta | undefined;
  readonly #now: () => Date;

  private constructor(dir: string, manifest: RunManifest, now: () => Date) {
    this.dir = dir;
    this.chapter = manifest.chapter;
    this.manifest = manifest;
    this.#now = now;
  }

  static manifestFile(paths: BookPaths, chapter: number): string {
    return path.join(runDir(paths, chapter), "run.json");
  }

  /** Opens the run of a chapter, or starts a new one. */
  static async open(
    paths: BookPaths,
    chapter: number,
    now: () => Date = () => new Date(),
  ): Promise<Run> {
    const dir = runDir(paths, chapter);
    const file = Run.manifestFile(paths, chapter);
    if (!(await pathExists(file))) {
      const at = now().toISOString();
      const run = new Run(dir, emptyManifest(chapter, at), now);
      await run.save();
      return run;
    }
    const manifest = parseJson(file, await readTextFile(file), runManifestSchema);
    const run = new Run(dir, manifest, now);
    await run.#loadArtifacts();
    return run;
  }

  /** The current version of the chapter. */
  get draft(): string | undefined {
    return this.drafts.at(-1);
  }

  get draftFile(): string | undefined {
    const name = this.manifest.drafts.at(-1);
    return name === undefined ? undefined : path.join(this.dir, name);
  }

  get audit(): AuditReport | undefined {
    return this.audits.at(-1);
  }

  async setIntent(intent: ChapterIntent): Promise<void> {
    this.intent = intent;
    this.manifest.hasIntent = true;
    await writeFileAtomic(path.join(this.dir, "intent.json"), json(intent));
    await writeFileAtomic(path.join(this.dir, "intent.md"), renderIntent(intent, this.chapter));
    await this.save();
  }

  async setContext(context: ComposedContext): Promise<void> {
    this.context = context;
    this.manifest.hasContext = true;
    await writeFileAtomic(path.join(this.dir, "context.json"), json(context));
    await this.save();
  }

  async addDraft(text: string): Promise<void> {
    this.manifest.draftCount++;
    const name = `draft-${this.manifest.draftCount}.md`;
    const input = text.normalize("NFC");
    const normalized = input.endsWith("\n") ? input : `${input}\n`;
    await writeFileAtomic(
      path.join(this.dir, name),
      normalized.endsWith("\n") ? normalized : `${normalized}\n`,
    );
    this.drafts.push(normalized);
    this.manifest.drafts.push(name);
    this.manifest.draftHash = contentHash(normalized);
    this.manifest.approvedHash = null;
    await this.save();
  }

  /** Re-reads the current draft from disk (after the author edited it). */
  async reloadDraft(): Promise<void> {
    const file = this.draftFile;
    if (file === undefined) return;
    this.drafts[this.drafts.length - 1] = (await readTextFile(file)).normalize("NFC");
  }

  async addAudit(report: AuditReport): Promise<void> {
    this.manifest.auditCount++;
    const name = `audit-${this.manifest.auditCount}.json`;
    await writeFileAtomic(path.join(this.dir, name), json(report));
    this.audits.push(report);
    this.manifest.audits.push(name);
    await this.save();
  }

  async setDelta(operations: DeltaOperation[]): Promise<void> {
    this.delta = { version: 1, chapter: this.chapter, operations };
    this.manifest.hasDelta = true;
    this.manifest.settle = null;
    await writeFileAtomic(path.join(this.dir, "delta.json"), json(this.delta));
    await this.save();
  }

  async setSettle(ok: boolean, issues: StateIssue[]): Promise<void> {
    this.manifest.settle = { ok, issues };
    await writeFileAtomic(path.join(this.dir, "settle.json"), json(this.manifest.settle));
    await this.save();
  }

  /** Saves the raw replies of a failed JSON step for the author to inspect. */
  async saveFailure(step: string, data: unknown): Promise<string> {
    const file = path.join(this.dir, `failed-${step}.json`);
    await writeFileAtomic(file, json(data));
    return file;
  }

  /** Forgets artifacts so the steps that make them run again. Old files stay on disk. */
  reset(kinds: ReadonlySet<ArtifactKind>): void {
    this.manifest.approvedHash = null;
    if (kinds.has("intent")) {
      this.intent = undefined;
      this.manifest.hasIntent = false;
    }
    if (kinds.has("context")) {
      this.context = undefined;
      this.manifest.hasContext = false;
    }
    if (kinds.has("drafts")) {
      this.drafts = [];
      this.manifest.drafts = [];
      this.manifest.length = null;
      this.manifest.draftHash = null;
      this.manifest.sourceHash = null;
    }
    if (kinds.has("audits")) {
      this.audits = [];
      this.manifest.audits = [];
      this.manifest.loops = {};
    }
    if (kinds.has("delta")) {
      this.delta = undefined;
      this.manifest.hasDelta = false;
    }
    if (kinds.has("settle")) this.manifest.settle = null;
    if (kinds.has("summary")) this.manifest.summaries.chapter = null;
    if (kinds.has("arc")) this.manifest.summaries.arc = null;
  }

  async setChapterSummary(summary: string): Promise<void> {
    this.manifest.summaries.chapter = summary.normalize("NFC");
    await this.save();
  }

  async setArcSummary(arc: { title: string | null; summary: string; book: string }): Promise<void> {
    this.manifest.summaries.arc = {
      title: arc.title?.normalize("NFC") ?? null,
      summary: arc.summary.normalize("NFC"),
      book: arc.book.normalize("NFC"),
    };
    await this.save();
  }

  log(step: string, outcome: string): void {
    this.manifest.history.push({ step, outcome, at: this.#now().toISOString() });
  }

  async setStatus(
    status: RunStatus,
    error: { messageKey: string; vars: MessageVars } | null = null,
  ): Promise<void> {
    this.manifest.status = status;
    this.manifest.error = error;
    await this.save();
  }

  async save(): Promise<void> {
    this.manifest.updatedAt = this.#now().toISOString();
    await writeFileAtomic(path.join(this.dir, "run.json"), json(this.manifest));
  }

  async #loadArtifacts(): Promise<void> {
    const read = (name: string) => readTextFileIfExists(path.join(this.dir, name));
    const file = (name: string) => path.join(this.dir, name);
    if (this.manifest.hasIntent) {
      const text = await read("intent.json");
      if (text !== undefined)
        this.intent = parseJson(file("intent.json"), text, chapterIntentSchema);
    }
    if (this.manifest.hasContext) {
      const text = await read("context.json");
      if (text !== undefined) this.context = JSON.parse(text) as ComposedContext;
    }
    for (const name of this.manifest.drafts)
      this.drafts.push(((await read(name)) ?? "").normalize("NFC"));
    for (const name of this.manifest.audits) {
      const text = await read(name);
      if (text !== undefined) this.audits.push(parseJson(file(name), text, auditReportSchema));
    }
    if (this.manifest.hasDelta) {
      const text = await read("delta.json");
      if (text !== undefined) this.delta = parseJson(file("delta.json"), text, stateDeltaSchema);
    }
  }
}

function emptyManifest(chapter: number, at: string): RunManifest {
  return {
    version: 1,
    chapter,
    mode: null,
    importId: null,
    draftHash: null,
    sourceHash: null,
    approvedHash: null,
    recheck: false,
    qualityDecision: null,
    status: "running",
    cursor: 0,
    drafts: [],
    draftCount: 0,
    audits: [],
    auditCount: 0,
    hasIntent: false,
    hasContext: false,
    hasDelta: false,
    settle: null,
    notes: [],
    feedback: [],
    loops: {},
    observerRetries: 0,
    summaries: { chapter: null, arc: null },
    length: null,
    usage: { input: 0, output: 0 },
    history: [],
    error: null,
    startedAt: at,
    updatedAt: at,
  };
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function parseJson<S extends z.ZodType>(file: string, text: string, schema: S): z.output<S> {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new RunFileError(file, error instanceof Error ? error.message : String(error));
  }
  const result = schema.safeParse(data);
  if (!result.success) throw new RunFileError(file, z.prettifyError(result.error));
  return result.data;
}

/** The plan as Markdown for the author, in the UI language. */
export function renderIntent(intent: ChapterIntent, chapter: number): string {
  const lines = [
    `# ${t("run.intent.title", { chapter })}${intent.title ? `: ${intent.title}` : ""}`,
    "",
    intent.summary,
    "",
  ];
  const section = (key: string, items: readonly string[]) => {
    if (items.length === 0) return;
    lines.push(`## ${t(key)}`, "", ...items.map((item) => `- ${item}`), "");
  };
  section("run.intent.goals", intent.goals);
  section("run.intent.beats", intent.beats);
  section("run.intent.mustInclude", intent.mustInclude);
  section("run.intent.mustAvoid", intent.mustAvoid);
  section("run.intent.characters", intent.characters);
  section("run.intent.threads", intent.threads);
  return `${lines.join("\n").trimEnd()}\n`;
}
