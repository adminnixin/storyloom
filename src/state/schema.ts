/**
 * Machine-owned story state: what has actually happened in the text so far.
 * Each part lives in its own JSON file under `books/<id>/state/`. Chapter 0 means
 * "before the story starts" (the initial state built from the bible).
 */
import { z } from "zod";

const chapter = z.int().min(0);
const id = z.string().min(1);
export const stateTextSchema = z.string().min(1);
const text = stateTextSchema;

export const characterStatusSchema = z.enum(["alive", "dead", "missing", "unknown"]);
export const objectStatusSchema = z.enum(["present", "lost", "destroyed", "consumed"]);
export const threadStatusSchema = z.enum(["open", "progressing", "resolved", "abandoned"]);

export const characterSchema = z.strictObject({
  id,
  name: text,
  aliases: z.array(z.string()),
  status: characterStatusSchema,
  /** The chapter in which `status` last changed. */
  statusSince: chapter,
  /** A location id. */
  location: id.nullable(),
  /** What the character knows, and since which chapter. */
  knowledge: z.array(z.strictObject({ fact: text, since: chapter, source: z.string().nullable() })),
  /** Object ids the character carries. An object is held by at most one character. */
  inventory: z.array(z.strictObject({ object: id, since: chapter })),
  relationships: z.array(
    z.strictObject({ with: id, kind: text, note: z.string().nullable(), since: chapter }),
  ),
  emotion: z.strictObject({ state: text, since: chapter }).nullable(),
  introducedIn: chapter,
  lastSeenIn: chapter,
});

export const storyObjectSchema = z.strictObject({
  id,
  name: text,
  status: objectStatusSchema,
  location: id.nullable(),
  note: z.string().nullable(),
  introducedIn: chapter,
});

export const locationSchema = z.strictObject({
  id,
  name: text,
  description: z.string().nullable(),
  parent: id.nullable(),
  introducedIn: chapter,
});

/** Foreshadowing and promises to the reader. */
export const threadSchema = z.strictObject({
  id,
  title: text,
  status: threadStatusSchema,
  introducedIn: chapter,
  lastAdvancedIn: chapter,
  /** How the thread is meant to pay off. */
  payoff: z.string().nullable(),
  notes: z.array(z.strictObject({ chapter, text })),
});

export const timelineEventSchema = z.strictObject({
  id,
  chapter,
  /** Story time, in the author's words ("the next morning", "Year 3, spring"). */
  when: z.string().nullable(),
  summary: text,
  participants: z.array(id),
  location: id.nullable(),
});

export const worldRuleSchema = z.strictObject({ id, rule: text, since: chapter });

/** A loose fact that fits nowhere else. `subjects` are ids of anything it is about. */
export const noteSchema = z.strictObject({ id, text, subjects: z.array(id), since: chapter });

export const customValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()),
]);

/** A record of a project-defined fact type (see `state.customTypes` in the config). */
export const customRecordSchema = z.strictObject({
  id,
  name: z.string().nullable(),
  fields: z.record(z.string(), customValueSchema),
  since: chapter,
  updatedIn: chapter,
});

export const charactersFileSchema = z.strictObject({
  version: z.literal(1),
  characters: z.array(characterSchema),
});
export const threadsFileSchema = z.strictObject({
  version: z.literal(1),
  threads: z.array(threadSchema),
});
export const timelineFileSchema = z.strictObject({
  version: z.literal(1),
  events: z.array(timelineEventSchema),
});
export const factsFileSchema = z.strictObject({
  version: z.literal(1),
  objects: z.array(storyObjectSchema),
  locations: z.array(locationSchema),
  rules: z.array(worldRuleSchema),
  notes: z.array(noteSchema),
  custom: z.record(z.string(), z.array(customRecordSchema)),
});
export const summariesFileSchema = z.strictObject({
  version: z.literal(1),
  chapters: z.array(z.strictObject({ chapter, summary: text })),
  arcs: z.array(
    z.strictObject({ id, title: z.string().nullable(), from: chapter, to: chapter, summary: text }),
  ),
  book: z.string().nullable(),
});
export const metaFileSchema = z.strictObject({
  version: z.literal(1),
  /** The last chapter whose changes are in this state. 0 before the first chapter. */
  lastChapter: chapter,
});

/** The whole state as one object; the format of `storyloom state edit`. */
export const storyStateSchema = z.strictObject({
  lastChapter: chapter,
  characters: z.array(characterSchema),
  threads: z.array(threadSchema),
  timeline: z.array(timelineEventSchema),
  facts: factsFileSchema.omit({ version: true }),
  summaries: summariesFileSchema.omit({ version: true }),
});

export type Character = z.output<typeof characterSchema>;
export type CharacterStatus = z.output<typeof characterStatusSchema>;
export type StoryObject = z.output<typeof storyObjectSchema>;
export type ObjectStatus = z.output<typeof objectStatusSchema>;
export type Location = z.output<typeof locationSchema>;
export type Thread = z.output<typeof threadSchema>;
export type ThreadStatus = z.output<typeof threadStatusSchema>;
export type TimelineEvent = z.output<typeof timelineEventSchema>;
export type WorldRule = z.output<typeof worldRuleSchema>;
export type Note = z.output<typeof noteSchema>;
export type CustomValue = z.output<typeof customValueSchema>;
export type CustomRecord = z.output<typeof customRecordSchema>;
export type Facts = Omit<z.output<typeof factsFileSchema>, "version">;
export type Summaries = Omit<z.output<typeof summariesFileSchema>, "version">;

export interface StoryState {
  characters: Character[];
  threads: Thread[];
  timeline: TimelineEvent[];
  facts: Facts;
  summaries: Summaries;
  lastChapter: number;
}

/** The state files and the schema each one must match. */
export const STATE_FILES = {
  characters: { file: "characters.json", schema: charactersFileSchema },
  threads: { file: "threads.json", schema: threadsFileSchema },
  timeline: { file: "timeline.json", schema: timelineFileSchema },
  facts: { file: "facts.json", schema: factsFileSchema },
  summaries: { file: "summaries.json", schema: summariesFileSchema },
  meta: { file: "meta.json", schema: metaFileSchema },
} as const;

export type StatePart = keyof typeof STATE_FILES;
export const STATE_PARTS = Object.keys(STATE_FILES) as StatePart[];

export function emptyState(): StoryState {
  return {
    characters: [],
    threads: [],
    timeline: [],
    facts: { objects: [], locations: [], rules: [], notes: [], custom: {} },
    summaries: { chapters: [], arcs: [], book: null },
    lastChapter: 0,
  };
}

/** Splits a state into the content of each file. */
export function stateToFiles(state: StoryState): Record<StatePart, unknown> {
  return {
    characters: { version: 1, characters: state.characters },
    threads: { version: 1, threads: state.threads },
    timeline: { version: 1, events: state.timeline },
    facts: { version: 1, ...state.facts },
    summaries: { version: 1, ...state.summaries },
    meta: { version: 1, lastChapter: state.lastChapter },
  };
}

/** Builds a state from validated file contents. */
export function stateFromFiles(files: {
  [P in StatePart]: z.output<(typeof STATE_FILES)[P]["schema"]>;
}): StoryState {
  const { version: _f, ...facts } = files.facts;
  const { version: _s, ...summaries } = files.summaries;
  return {
    characters: files.characters.characters,
    threads: files.threads.threads,
    timeline: files.timeline.events,
    facts,
    summaries,
    lastChapter: files.meta.lastChapter,
  };
}
