/**
 * The variables a prompt template can use. A piece that does not exist yet (the intent
 * before planning, the draft before drafting) is left out, so a template that uses it too
 * early fails with a clear error instead of sending an empty prompt.
 *
 * Optional pieces are lists of 0 or 1 items (previous, notes, feedback, intent.titles,
 * context.threads[].payoffs), because templates only have {{#each}}, no {{#if}}.
 */
import { languageName } from "../agents/agent.ts";
import type { BookConfig } from "../book/schema.ts";
import { stateForPrompt } from "../context/compose.ts";
import { resolveLengthUnit } from "../i18n/segment.ts";
import { arcRange } from "../state/summaries.ts";
import type { StepContext } from "./types.ts";

/** `book.*` for templates. */
export function bookVars(id: string, book: BookConfig, promptsLocale: string) {
  return {
    id,
    title: book.title,
    language: book.language,
    languageName: languageName(book.language, promptsLocale),
    genre: book.genre ?? "",
    mode: book.mode,
    lengthUnit: resolveLengthUnit(book.language, book.lengthUnit),
  };
}

export function buildVars(context: StepContext): Record<string, unknown> {
  const { env, run } = context;
  const { book } = env;
  const range = book.target.chapterLength;
  const vars: Record<string, unknown> = {
    book: bookVars(env.paths.id, book, env.agents.promptsLocale),
    chapter: {
      number: run.chapter,
      lengthMin: range.min,
      lengthMax: range.max,
      ...(run.manifest.length ? { length: run.manifest.length.value } : {}),
    },
    bible: {
      premise: env.bible.premise,
      style: env.bible.style,
      rules: env.bible.rules,
      outline: env.bible.outline,
      focus: env.bible.focus,
    },
    state: stateForPrompt(env.state),
    previous: env.previous,
    notes: run.manifest.notes,
    feedback: run.manifest.feedback,
    dimensions: env.dimensions,
    summaries: summaryVars(context),
  };
  if (run.intent)
    vars.intent = { ...run.intent, titles: run.intent.title ? [run.intent.title] : [] };
  if (run.context) vars.context = run.context;
  if (run.draft !== undefined) vars.draft = run.draft;
  if (run.audit) vars.audit = run.audit;
  return vars;
}

/**
 * `summaries.*`: this chapter's summary (0 or 1 items, once summarized), the arc that would
 * end with this chapter (its chapters' summaries, this one included) and the book summary
 * so far (0 or 1 items).
 */
function summaryVars({ env, run }: StepContext) {
  const { summaries } = env.state;
  const current = run.manifest.summaries.chapter;
  const { from, to } = arcRange(summaries, run.chapter);
  const chapters = summaries.chapters.filter((s) => s.chapter >= from && s.chapter < to);
  return {
    chapter: current === null ? [] : [current],
    /** The earlier chapters of the current arc, as 0 or 1 groups of `items`. */
    arcSoFar: chapters.length === 0 ? [] : [{ items: chapters }],
    arc: {
      from,
      to,
      chapters: current === null ? chapters : [...chapters, { chapter: to, summary: current }],
    },
    book: summaries.book === null ? [] : [summaries.book],
  };
}
