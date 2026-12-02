import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import type { Command } from "commander";
import { t } from "../i18n/index.ts";
import { editorCommand, openInEditor } from "../io/editor.ts";
import { readTextFile, writeTextFile } from "../io/fs.ts";
import { checkIntegrity } from "../state/integrity.ts";
import { formatStateIssue, hasErrors } from "../state/issues.ts";
import { renderProjection, renderProjections, type ProjectionPart } from "../state/projections.ts";
import { storyStateSchema, type StoryState } from "../state/schema.ts";
import { loadState, replaceState } from "../state/store.ts";
import { reportKnownError, requireBook, stateOptions, type BookContext } from "./context.ts";
import { fail, printErrorLines, printJson, printLines } from "./output.ts";
import { terminalConfirm, type Confirm } from "./prompt.ts";

export const SHOWN_PARTS: readonly ProjectionPart[] = [
  "characters",
  "threads",
  "timeline",
  "facts",
  "summaries",
];

export function registerState(program: Command): void {
  const state = program.command("state").description(t("cli.state.description"));

  state
    .command("show")
    .description(t("cli.state.show.description"))
    .argument("[part]", t("cli.state.show.argument"))
    .action(async (part: string | undefined, _flags: unknown, command: Command) => {
      const context = await requireBook(command, "state show");
      if (!context) return;
      const { json } = context.options;
      if (part !== undefined && !SHOWN_PARTS.includes(part as ProjectionPart)) {
        fail(json, "state show", [t("cli.state.badPart", { part, parts: SHOWN_PARTS.join(", ") })]);
        return;
      }
      try {
        const current = await loadState(context.paths.state);
        if (json) {
          printJson({
            ok: true,
            command: "state show",
            book: context.paths.id,
            lastChapter: current.lastChapter,
            ...(part ? { [part]: partOf(current, part as ProjectionPart) } : { state: current }),
          });
          return;
        }
        const language = context.book.language;
        printLines([
          part === undefined
            ? Object.values(renderProjections(current, language)).join("\n")
            : renderProjection(current, part as ProjectionPart, language),
        ]);
      } catch (error) {
        if (!reportKnownError(error, json, "state show")) throw error;
      }
    });

  state
    .command("edit")
    .description(t("cli.state.edit.description"))
    .action(async (_flags: unknown, command: Command) => {
      const context = await requireBook(command, "state edit");
      if (!context) return;
      const { json, yes } = context.options;
      try {
        const outcome = await editState(context, {
          edit: (file) => {
            if (!json) printErrorLines([t("cli.state.editing", { file, editor: editorCommand() })]);
            return openInEditor(file);
          },
          // Asking "edit again?" with --yes would loop forever; never repeat then.
          confirm: yes ? () => Promise.resolve(false) : terminalConfirm(false),
          report: (lines) => (json ? undefined : printErrorLines(lines)),
        });
        if (outcome.status === "invalid" || outcome.status === "editorFailed") process.exitCode = 1;
        if (json)
          printJson({
            ok: outcome.status === "saved" || outcome.status === "unchanged",
            command: "state edit",
            ...outcome,
          });
        else printLines([outcomeMessage(outcome)]);
      } catch (error) {
        if (!reportKnownError(error, json, "state edit")) throw error;
      }
    });
}

function partOf(state: StoryState, part: ProjectionPart): unknown {
  return state[part];
}

export interface EditDeps {
  /** Opens the file for editing and resolves with the editor's exit code. */
  edit: (file: string) => Promise<number>;
  /** Asked when the edited state is invalid: open the editor again? */
  confirm: Confirm;
  /** Shows problems and warnings to the user. */
  report: (lines: string[]) => void;
  tempDir?: string;
  now?: Date;
}

export type EditOutcome =
  | { status: "saved"; file: string; trash: string; warnings: string[] }
  | { status: "unchanged"; file: string }
  | { status: "invalid"; file: string; problems: string[] }
  | { status: "editorFailed"; file: string; code: number };

/**
 * Lets the user edit the whole state as one JSON file. The result is saved only if it
 * matches the schema and passes the integrity checks; the old state goes to `.trash/`.
 */
export async function editState(context: BookContext, deps: EditDeps): Promise<EditOutcome> {
  const current = await loadState(context.paths.state);
  const file = path.join(
    deps.tempDir ?? os.tmpdir(),
    `storyloom-${context.paths.id}-state-${randomBytes(3).toString("hex")}.json`,
  );
  const original = `${JSON.stringify(current, null, 2)}\n`;
  await writeTextFile(file, original);

  for (;;) {
    const code = await deps.edit(file);
    if (code !== 0) return { status: "editorFailed", file, code };
    const text = await readTextFile(file);
    if (text.trim() === original.trim()) return { status: "unchanged", file };

    const checked = checkEdited(text, context);
    if (checked.ok) {
      if (checked.warnings.length > 0) deps.report(checked.warnings);
      const trash = await replaceState(
        context.paths,
        checked.state,
        stateOptions(context),
        deps.now,
      );
      return { status: "saved", file, trash, warnings: checked.warnings };
    }
    deps.report([t("cli.state.invalid"), ...checked.problems.map((line) => `  ${line}`)]);
    if (!(await deps.confirm(t("cli.state.editAgain"))))
      return { status: "invalid", file, problems: checked.problems };
  }
}

function checkEdited(
  text: string,
  context: BookContext,
): { ok: true; state: StoryState; warnings: string[] } | { ok: false; problems: string[] } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      problems: [
        t("state.error.json", { detail: error instanceof Error ? error.message : String(error) }),
      ],
    };
  }
  const parsed = storyStateSchema.safeParse(data);
  if (!parsed.success)
    return {
      ok: false,
      problems: parsed.error.issues.map((issue) =>
        t("state.error.schema", {
          path: issue.path.map(String).join(".") || "$",
          detail: issue.message,
        }),
      ),
    };
  const issues = checkIntegrity(parsed.data, context.config.state.customTypes);
  const lines = issues.map(formatStateIssue);
  if (hasErrors(issues)) return { ok: false, problems: lines };
  return { ok: true, state: parsed.data, warnings: lines };
}

function outcomeMessage(outcome: EditOutcome): string {
  switch (outcome.status) {
    case "saved":
      return t("cli.state.saved", { trash: outcome.trash });
    case "unchanged":
      return t("cli.state.unchanged");
    case "invalid":
      return t("cli.state.kept", { file: outcome.file });
    case "editorFailed":
      return t("cli.state.editorFailed", { code: outcome.code });
  }
}
