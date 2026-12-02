/**
 * The summary hierarchy: chapter → arc → book. Pure functions over the state; the commit
 * step writes the result together with the chapter.
 */
import type { StoryState, Summaries } from "./schema.ts";

/** Summaries made during a chapter's run, waiting for the commit. */
export interface StagedSummaries {
  chapter: string | null;
  arc: { title: string | null; summary: string; book: string } | null;
}

export const NO_SUMMARIES: StagedSummaries = { chapter: null, arc: null };

/** The chapters an arc ending at `chapter` covers: from just after the last arc. */
export function arcRange(summaries: Summaries, chapter: number): { from: number; to: number } {
  const lastEnd = summaries.arcs.reduce((end, arc) => Math.max(end, arc.to), 0);
  return { from: Math.min(lastEnd + 1, chapter), to: chapter };
}

/** Adds a chapter's staged summaries to the state. Returns a new state. */
export function applySummaries(
  state: StoryState,
  chapter: number,
  staged: StagedSummaries,
): StoryState {
  if (staged.chapter === null && staged.arc === null) return state;
  let { chapters, arcs, book } = state.summaries;
  if (staged.chapter !== null) {
    chapters = [
      ...chapters.filter((entry) => entry.chapter !== chapter),
      { chapter, summary: staged.chapter },
    ].sort((a, b) => a.chapter - b.chapter);
  }
  if (staged.arc !== null) {
    const { from, to } = arcRange(state.summaries, chapter);
    arcs = [
      ...arcs.filter((arc) => arc.to < from),
      { id: `${from}-${to}`, title: staged.arc.title, from, to, summary: staged.arc.summary },
    ];
    book = staged.arc.book;
  }
  return { ...state, summaries: { chapters, arcs, book } };
}
