/**
 * Long-range memory for one chapter: past passages and state facts that match what the
 * chapter is about. Everything is built in memory from the committed chapters and the state.
 */
import type { ChapterIntent } from "../agents/schemas.ts";
import type { LengthUnit } from "../i18n/segment.ts";
import type { StoryState } from "../state/schema.ts";
import { Bm25Index } from "./bm25.ts";
import { chunkChapter, type Passage } from "./chunk.ts";
import { createTokenizer } from "./tokenize.ts";

export interface RecalledPassage {
  chapter: number;
  text: string;
  score: number;
}

export type FactKind = "event" | "knowledge" | "note" | "rule";

export interface RecalledFact {
  kind: FactKind;
  /** The chapter the fact comes from. */
  chapter: number;
  /** Names of who or what the fact is about. */
  subjects: string[];
  /** Story time of an event, in the author's words; "" when unknown or not an event. */
  when: string;
  text: string;
  score: number;
}

export interface MemoryInput {
  chapters: readonly { number: number; text: string }[];
  state: StoryState;
  language: string;
  unit: LengthUnit;
  /** Passage length, in `unit`. */
  chunkLength: number;
}

export interface RecallOptions {
  passages: number;
  facts: number;
  /** Text already in the prompt (the end of the previous chapter); passages in it are skipped. */
  skip?: readonly { number: number; tail: string }[];
  /** Characters whose knowledge is already in the prompt (the chapter's cast). */
  castIds?: readonly string[];
}

interface FactItem extends Omit<RecalledFact, "score"> {
  owner: string | null;
}

export class Memory {
  readonly #passages: Bm25Index<Passage>;
  readonly #facts: Bm25Index<FactItem>;
  readonly #texts: ReadonlyMap<number, string>;

  constructor(input: MemoryInput) {
    const tokenize = createTokenizer(input.language);
    this.#passages = new Bm25Index(tokenize);
    this.#facts = new Bm25Index(tokenize);
    const texts = new Map<number, string>();
    for (const chapter of input.chapters) {
      const text = chapter.text.normalize("NFC");
      texts.set(chapter.number, text);
      for (const passage of chunkChapter(chapter.number, text, {
        length: input.chunkLength,
        unit: input.unit,
        language: input.language,
      }))
        this.#passages.add(passage, passage.text);
    }
    this.#texts = texts;
    for (const fact of stateFacts(input.state))
      this.#facts.add(fact, [fact.text, fact.when, ...fact.subjects].join("\n"));
  }

  get passageCount(): number {
    return this.#passages.size;
  }

  recall(
    query: string,
    options: RecallOptions,
  ): { passages: RecalledPassage[]; facts: RecalledFact[] } {
    const skipFrom = new Map<number, number>();
    for (const { number, tail } of options.skip ?? []) {
      const at = tail === "" ? -1 : (this.#texts.get(number)?.lastIndexOf(tail) ?? -1);
      if (at >= 0) skipFrom.set(number, at);
    }
    const passages = this.#passages
      .search(query, options.passages, (p) => {
        const from = skipFrom.get(p.chapter);
        return from === undefined || p.start < from;
      })
      .map(({ item, score }) => ({ chapter: item.chapter, text: item.text, score }));

    const cast = new Set(options.castIds ?? []);
    const facts = this.#facts
      .search(query, options.facts, (fact) => fact.owner === null || !cast.has(fact.owner))
      .map(({ item: { owner: _owner, ...fact }, score }) => ({ ...fact, score }));
    return { passages, facts };
  }
}

export function buildMemory(input: MemoryInput): Memory {
  return new Memory(input);
}

/** The search query for a chapter: its plan, its cast and the threads it advances. */
export function chapterQuery(intent: ChapterIntent, state: StoryState): string {
  const names: string[] = [];
  for (const ref of intent.characters) {
    const character = state.characters.find((c) => c.id === ref);
    names.push(...(character ? [character.name, ...character.aliases] : [ref]));
  }
  const threads = state.threads
    .filter((thread) => intent.threads.includes(thread.id))
    .map((thread) => thread.title);
  return [
    intent.title ?? "",
    intent.summary,
    ...intent.goals,
    ...intent.beats,
    ...intent.mustInclude,
    ...names,
    ...threads,
  ].join("\n");
}

/** Facts from the state that can be recalled: events, knowledge, notes and world rules. */
function stateFacts(state: StoryState): FactItem[] {
  const nameOf = (id: string): string =>
    state.characters.find((c) => c.id === id)?.name ??
    state.facts.objects.find((o) => o.id === id)?.name ??
    state.facts.locations.find((l) => l.id === id)?.name ??
    id;
  const facts: FactItem[] = [];
  for (const event of state.timeline)
    facts.push({
      kind: "event",
      chapter: event.chapter,
      subjects: [
        ...event.participants.map(nameOf),
        ...(event.location === null ? [] : [nameOf(event.location)]),
      ],
      when: event.when ?? "",
      text: event.summary,
      owner: null,
    });
  for (const character of state.characters)
    for (const known of character.knowledge)
      facts.push({
        kind: "knowledge",
        chapter: known.since,
        subjects: [character.name],
        when: "",
        text: known.fact,
        owner: character.id,
      });
  for (const note of state.facts.notes)
    facts.push({
      kind: "note",
      chapter: note.since,
      subjects: note.subjects.map(nameOf),
      when: "",
      text: note.text,
      owner: null,
    });
  for (const rule of state.facts.rules)
    facts.push({
      kind: "rule",
      chapter: rule.since,
      subjects: [],
      when: "",
      text: rule.rule,
      owner: null,
    });
  return facts;
}
