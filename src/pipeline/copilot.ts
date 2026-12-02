/**
 * Copilot mode: the author writes each chapter in `drafts/<nnnn>.md`; the agents only plan,
 * audit and track state. The drafting step reads that file instead of calling the writer, and
 * steps that would rewrite the author's prose (reviser, normalizer) are skipped.
 */
import path from "node:path";
import type { ChapterIntent } from "../agents/schemas.ts";
import { draftFile } from "../book/paths.ts";
import { t } from "../i18n/index.ts";
import { pathExists, readTextFileIfExists, writeFileAtomic } from "../io/fs.ts";
import { contentHash } from "../io/hash.ts";
import type { StepContext, StepOutcome } from "./types.ts";

const COMMENT = /<!--[\s\S]*?-->/gu;

/** The author's text without HTML comments (where the plan is shown), or "" when empty. */
export function authorText(file: string): string {
  return file.replace(COMMENT, "").normalize("NFC").trim();
}

/** Takes the author's draft as the chapter, or makes the file and waits for the author. */
export async function authorDraft(context: StepContext): Promise<StepOutcome> {
  const { env, run } = context;
  const file = draftFile(env.paths, run.chapter);
  const source = await readTextFileIfExists(file);
  const text = authorText(source ?? "");
  if (text === "") {
    if (!(await pathExists(file)))
      await writeFileAtomic(file, draftTemplate(run.chapter, run.intent));
    return { status: "await-author", file };
  }
  run.manifest.sourceHash = contentHash(source);
  await run.addDraft(text);
  return {
    status: "ok",
    info: { messageKey: "pipeline.info.authorDraft", vars: { file: path.basename(file) } },
  };
}

/** A new draft file: the plan as a comment, which is removed before the audit. */
export function draftTemplate(chapter: number, intent: ChapterIntent | undefined): string {
  const lines = [`<!--`, t("pipeline.copilot.intro", { chapter })];
  if (intent) {
    const list = (key: string, items: readonly string[]) =>
      items.length === 0 ? [] : ["", `${t(key)}:`, ...items.map((item) => `- ${item}`)];
    lines.push(
      "",
      ...(intent.title ? [`# ${intent.title}`, ""] : []),
      intent.summary,
      ...list("pipeline.copilot.goals", intent.goals),
      ...list("pipeline.copilot.beats", intent.beats),
      ...list("pipeline.copilot.mustInclude", intent.mustInclude),
      ...list("pipeline.copilot.mustAvoid", intent.mustAvoid),
    );
  }
  lines.push("-->", "", "");
  // "--" may not appear inside an HTML comment, so the plan cannot end it early.
  return lines
    .map((line, i) => (i === 0 || line === "-->" ? line : line.replaceAll("--", "–")))
    .join("\n");
}

/** Archive the consumed source after commit, preserving the live author file. */
export async function retireDraft(context: StepContext, stamp: string): Promise<void> {
  const { env, run } = context;
  const file = draftFile(env.paths, run.chapter);
  // Copy the consumed version into recovery storage. Leave the author's source in place:
  // an external editor can save a newer version at any time, even after our last check.
  const source = await readTextFileIfExists(file);
  if (source !== undefined && contentHash(source) === run.manifest.sourceHash)
    await writeFileAtomic(
      path.join(env.paths.trash, `draft-${stamp}-${path.basename(file)}`),
      source,
    );
}
