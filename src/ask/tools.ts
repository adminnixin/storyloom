/**
 * The Ask agent's tools. Each one is a core function behind a zod schema: the model never
 * gets a shell or raw file access, only these calls, and code checks every argument.
 *
 * Kinds:
 * - read:        runs at once;
 * - change:      runs at once and is shown (writing a chapter still has its own review);
 * - destructive: the author must confirm (rollback; overwriting a bible file with their text).
 *
 * Descriptions live in ask-tools.yaml, so the wording is the author's to change.
 */
import path from "node:path";
import { z } from "zod";
import { bibleFile, listBookSummaries, readBook, readChapter } from "../app/books.ts";
import { loadChapters } from "../book/chapters.ts";
import { EXPORT_FORMATS, exportToFile } from "../book/export.ts";
import { resolveBook, type LoadedBook } from "../book/find.ts";
import { hasAuthorText } from "../book/style.ts";
import type { StoryloomConfig } from "../config/schema.ts";
import { formatIssue, parseYaml } from "../config/yaml.ts";
import { t } from "../i18n/index.ts";
import { resolveLengthUnit } from "../i18n/segment.ts";
import { listFilesRecursive, readTextFileIfExists, writeFileAtomic } from "../io/fs.ts";
import { packageDefaultsDir } from "../io/paths.ts";
import type { JSONSchema, ToolSpec } from "../llm/types.ts";
import { toJsonSchema } from "../llm/structured.ts";
import { buildMemory } from "../memory/retrieve.ts";
import { PROJECTION_FILES, renderProjection, type ProjectionPart } from "../state/projections.ts";
import { loadState, planRollback, rollback } from "../state/store.ts";

export type ToolKind = "read" | "change" | "destructive";

/** What the tools need from the program that runs them (the CLI or the desktop app). */
export interface AskHost {
  root: string;
  config: StoryloomConfig;
  /** Writes the next chapter with the host's own progress and review UI. */
  writeChapter(bookId: string, note: string | null): Promise<{ status: string; message: string }>;
}

interface ToolDefinition<A extends z.ZodRawShape> {
  name: string;
  kind: ToolKind;
  args: z.ZodObject<A>;
  /** For tools that may need a yes: what the author is asked, or null when no yes is needed. */
  confirm?: (args: z.output<z.ZodObject<A>>, host: AskHost) => Promise<string | null>;
  run: (args: z.output<z.ZodObject<A>>, host: AskHost) => Promise<string>;
}

export interface AskTool {
  name: string;
  kind: ToolKind;
  spec: ToolSpec;
  /** Checks the model's arguments; an error message (UI language) when they do not fit. */
  parse(text: string): { ok: true; args: unknown } | { ok: false; error: string };
  confirm(args: unknown, host: AskHost): Promise<string | null>;
  run(args: unknown, host: AskHost): Promise<string>;
}

/** A failure the model should see and explain, in the UI language. */
export class ToolError extends Error {}

const book = z.string().nullable();

async function loadBook(host: AskHost, id: string | null): Promise<LoadedBook> {
  const lookup = await resolveBook(host.root, id ?? undefined);
  if (!lookup.ok) throw new ToolError(t(lookup.messageKey, lookup.vars));
  return { paths: lookup.paths, book: lookup.book };
}

const value = <T>(result: { ok: true; value: T } | { ok: false; error: string[] }): T => {
  if (!result.ok) throw new ToolError(result.error.join(" "));
  return result.value;
};

const json = (data: unknown) => JSON.stringify(data, null, 1);

/** Keeps each tool's argument types while the list holds them all. */
function define<A extends z.ZodRawShape>(
  definition: ToolDefinition<A>,
): ToolDefinition<z.ZodRawShape> {
  return definition as unknown as ToolDefinition<z.ZodRawShape>;
}

const PARTS = Object.keys(PROJECTION_FILES) as [ProjectionPart, ...ProjectionPart[]];

const DEFINITIONS: ToolDefinition<z.ZodRawShape>[] = [
  define({
    name: "list_books",
    kind: "read",
    args: z.strictObject({}),
    run: async (_args, host) => json(value(await listBookSummaries(host.root))),
  }),
  define({
    name: "book_status",
    kind: "read",
    args: z.strictObject({ book }),
    run: async (args, host) => {
      const { paths } = await loadBook(host, args.book);
      const { bible: _bible, ...detail } = value(await readBook(host.root, paths.id));
      return json(detail);
    },
  }),
  define({
    name: "read_chapter",
    kind: "read",
    args: z.strictObject({ book, chapter: z.int().min(1) }),
    run: async (args, host) => {
      const { paths } = await loadBook(host, args.book);
      return value(await readChapter(host.root, paths.id, args.chapter));
    },
  }),
  define({
    name: "read_bible",
    kind: "read",
    args: z.strictObject({ book, file: z.string().nullable() }),
    run: async (args, host) => {
      const { paths } = await loadBook(host, args.book);
      if (args.file === null) return json(await bibleFiles(paths.bible));
      const file = bibleFile(paths.bible, args.file);
      const text = file === undefined ? undefined : await readTextFileIfExists(file);
      if (text === undefined) throw new ToolError(t("app.books.noBibleFile", { file: args.file }));
      return text;
    },
  }),
  define({
    name: "show_state",
    kind: "read",
    args: z.strictObject({ book, part: z.enum(PARTS) }),
    run: async (args, host) => {
      const loaded = await loadBook(host, args.book);
      const state = await loadState(loaded.paths.state);
      return renderProjection(state, args.part, loaded.book.language);
    },
  }),
  define({
    name: "search",
    kind: "read",
    args: z.strictObject({ book, query: z.string().min(1) }),
    run: async (args, host) => {
      const loaded = await loadBook(host, args.book);
      const state = await loadState(loaded.paths.state);
      const unit = resolveLengthUnit(loaded.book.language, loaded.book.lengthUnit);
      const memory = buildMemory({
        chapters: await loadChapters(loaded.paths, state.lastChapter),
        state,
        language: loaded.book.language,
        unit,
        chunkLength: host.config.memory.chunkLength[unit],
      });
      const { passages: count, facts } = host.config.memory;
      return json(memory.recall(args.query, { passages: count, facts }));
    },
  }),
  define({
    name: "write_chapter",
    kind: "change",
    args: z.strictObject({ book, note: z.string().nullable() }),
    run: async (args, host) => {
      const { paths } = await loadBook(host, args.book);
      return json(await host.writeChapter(paths.id, args.note));
    },
  }),
  define({
    name: "save_bible",
    kind: "change",
    args: z.strictObject({ book, file: z.string().min(1), text: z.string() }),
    // Replacing what the author wrote needs their yes; a new or template-only file does not.
    confirm: async (args, host) => {
      const { paths } = await loadBook(host, args.book);
      const file = bibleFile(paths.bible, args.file);
      const old = file === undefined ? undefined : await readTextFileIfExists(file);
      return old !== undefined && hasAuthorText(old)
        ? t("ask.confirm.saveBible", { file: args.file, book: paths.id })
        : null;
    },
    run: async (args, host) => {
      const { paths } = await loadBook(host, args.book);
      const file = bibleFile(paths.bible, args.file);
      if (file === undefined) throw new ToolError(t("app.books.noBibleFile", { file: args.file }));
      await writeFileAtomic(file, `${args.text.normalize("NFC").trim()}\n`);
      return t("app.books.bibleSaved", { file: args.file });
    },
  }),
  define({
    name: "export_book",
    kind: "change",
    args: z.strictObject({ book, format: z.enum(EXPORT_FORMATS) }),
    run: async (args, host) => {
      const loaded = await loadBook(host, args.book);
      const result = await exportToFile(host.root, loaded.paths, loaded.book, {
        format: args.format,
        from: null,
        to: null,
        out: null,
      });
      return t("cli.export.done", { count: result.chapters, file: result.file });
    },
  }),
  define({
    name: "rollback",
    kind: "destructive",
    args: z.strictObject({ book, chapter: z.int().min(1) }),
    confirm: async (args, host) => {
      const { paths } = await loadBook(host, args.book);
      const plan = await planRollback(paths, args.chapter);
      return t("ask.confirm.rollback", {
        book: paths.id,
        chapter: args.chapter,
        last: plan.lastChapter,
      });
    },
    run: async (args, host) => {
      const loaded = await loadBook(host, args.book);
      await rollback(loaded.paths, args.chapter, {
        language: loaded.book.language,
        customTypes: host.config.state.customTypes,
      });
      return t("ask.done.rollback", { chapter: args.chapter });
    },
  }),
];

async function bibleFiles(dir: string): Promise<string[]> {
  return (await listFilesRecursive(dir))
    .map((file) => file.split(path.sep).join("/"))
    .filter((file) => file.endsWith(".md"))
    .sort();
}

const descriptionsSchema = z.record(
  z.string(),
  z.strictObject({
    description: z.string().min(1),
    arguments: z.record(z.string(), z.string().min(1)).default({}),
  }),
);

/** A broken or incomplete ask-tools.yaml. */
export class AskToolsError extends Error {
  readonly lines: string[];

  constructor(lines: string[]) {
    super(lines.join("\n"));
    this.name = "AskToolsError";
    this.lines = lines;
  }
}

const FILE_NAME = "ask-tools.yaml";

/** The tools with their descriptions from the project's ask-tools.yaml (or the shipped one). */
export async function loadAskTools(
  root: string,
  defaultsDir: string = packageDefaultsDir,
): Promise<AskTool[]> {
  const own = path.join(root, FILE_NAME);
  const ownText = await readTextFileIfExists(own);
  const file = ownText === undefined ? path.join(defaultsDir, FILE_NAME) : own;
  const parsed = parseYaml(
    ownText ?? (await readTextFileIfExists(file)) ?? "",
    file,
    descriptionsSchema,
  );
  if (!parsed.ok)
    throw new AskToolsError([
      t("pipeline.error.invalid", { file }),
      ...parsed.issues.map((issue) => `  ${formatIssue(issue, file)}`),
    ]);
  return DEFINITIONS.map((definition) => {
    const described = parsed.value[definition.name];
    const missing = (name: string) =>
      new AskToolsError([t("ask.error.noDescription", { file, tool: name })]);
    if (!described) throw missing(definition.name);
    const schema = toJsonSchema(definition.args) as JSONSchema & {
      properties?: Record<string, JSONSchema>;
    };
    for (const [name, property] of Object.entries(schema.properties ?? {})) {
      const text = described.arguments[name];
      if (text === undefined) throw missing(`${definition.name}.${name}`);
      property.description = text;
    }
    return makeTool(definition, {
      name: definition.name,
      description: described.description,
      parameters: schema,
      strict: true,
    });
  });
}

function makeTool(definition: ToolDefinition<z.ZodRawShape>, spec: ToolSpec): AskTool {
  return {
    name: definition.name,
    kind: definition.kind,
    spec,
    parse(text) {
      let data: unknown;
      try {
        data = JSON.parse(text === "" ? "{}" : text);
      } catch {
        return { ok: false, error: t("ask.error.badJson", { tool: definition.name }) };
      }
      const result = definition.args.safeParse(data);
      return result.success
        ? { ok: true, args: result.data }
        : {
            ok: false,
            error: t("ask.error.badArgs", {
              tool: definition.name,
              detail: z.prettifyError(result.error),
            }),
          };
    },
    confirm: (args, host) =>
      definition.confirm
        ? definition.confirm(args as never, host)
        : Promise.resolve(definition.kind === "destructive" ? definition.name : null),
    run: (args, host) => definition.run(args as never, host),
  };
}
