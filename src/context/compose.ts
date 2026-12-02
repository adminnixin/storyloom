/**
 * Builds the writer's context for one chapter, under a token budget.
 *
 * Protected (never trimmed): rules, style, the cast of the chapter, the unresolved threads
 * and the end of the previous chapter. The plan itself is part of the prompt.
 * Compressible (trimmed lowest relevance first): the book, arc and chapter summaries,
 * passages and facts recalled from earlier chapters, world cards and the other characters.
 *
 * Wording stays in the prompt templates: the composer only hands over named pieces.
 * Optional sections are lists of 0 or 1 groups (`{ items }`), because templates only have
 * {{#each}}: a heading inside the group shows only when there is something under it.
 */
import type { ChapterIntent } from "../agents/schemas.ts";
import type { Bible, BibleCard } from "../book/bible.ts";
import { countLength, type LengthUnit } from "../i18n/segment.ts";
import { Bm25Index } from "../memory/bm25.ts";
import { chapterQuery, type FactKind, type Memory } from "../memory/retrieve.ts";
import { createTokenizer } from "../memory/tokenize.ts";
import { holderOf } from "../state/apply.ts";
import type { Character, StoryState } from "../state/schema.ts";
import type { ContextBudget } from "./budget.ts";
import type { TokenEstimator } from "./tokens.ts";

/** About this much of the previous chapter's end is kept (in the book's length unit). */
export const PREVIOUS_TAIL_LENGTH = 1500;

const NONE = "—";

export interface CharacterContext {
  id: string;
  name: string;
  card: string;
  status: string;
  location: string;
  mood: string;
  carries: string;
  knows: string[];
}

export interface ThreadContext {
  id: string;
  title: string;
  status: string;
  /** The planned payoff, as a list of 0 or 1 items. */
  payoffs: string[];
  notes: string[];
}

/** A section that is either missing (no group) or has at least one item. */
export interface Group<T> {
  items: T[];
}

export interface StoryContext {
  /** The summary of the whole book so far, as a list of 0 or 1 items. */
  book: string[];
  arcs: Group<{ titles: string[]; from: number; to: number; summary: string }>[];
  chapters: Group<{ chapter: number; summary: string }>[];
}

export interface FactContext {
  kind: FactKind;
  chapter: number;
  /** Who or what the fact is about, joined with ", "; "—" for nobody. */
  subjects: string;
  when: string;
  text: string;
}

export type CompressiblePart =
  "book" | "arcs" | "chapters" | "recalled" | "facts" | "world" | "others";

export interface BudgetReport extends Partial<ContextBudget> {
  /** Estimated tokens of the context: protected parts plus what was kept. */
  used: number;
  /** Estimated tokens of the protected parts. */
  protected: number;
  /** True when the protected parts alone are over the limit. */
  overLimit: boolean;
  kept: Record<CompressiblePart, number>;
  dropped: Record<CompressiblePart, number>;
}

export interface ComposedContext {
  style: string;
  rules: string;
  characters: CharacterContext[];
  threads: ThreadContext[];
  world: { id: string; name: string; text: string }[];
  /** The end of the previous chapter, as a list of 0 or 1 items. */
  previous: { number: number; tail: string }[];
  story: StoryContext;
  /** Passages from earlier chapters that match this chapter's plan, in story order. */
  recalled: Group<{ chapter: number; text: string }>[];
  /** State facts that match this chapter's plan, in story order. */
  facts: Group<FactContext>[];
  /** Characters who are not in this chapter, one line each. */
  others: Group<{ id: string; name: string; status: string; location: string }>[];
  budget: BudgetReport;
}

export interface ComposeInput {
  bible: Bible;
  state: StoryState;
  intent: ChapterIntent;
  /** The end of the previous chapter (see previousChapter), as a list of 0 or 1 items. */
  previous: { number: number; tail: string }[];
  language: string;
  /** Earlier chapters and state facts to recall from. Without it, nothing is recalled. */
  memory?: Memory | undefined;
  /** At most this many passages and facts are recalled. */
  recall?: { passages: number; facts: number } | undefined;
  /** The token limit and how to estimate tokens. Without it, everything is kept. */
  budget?: { limits: ContextBudget; estimate: TokenEstimator } | undefined;
}

/** Relevance of each compressible item, from 0 to 1. Higher is kept first. */
const RELEVANCE = {
  book: 1,
  /** The latest chapter summary; each older one counts this much less. */
  chapter: 0.95,
  chapterDecay: 0.9,
  /** A chapter summary that an arc summary already covers counts half. */
  coveredByArc: 0.5,
  arc: 0.8,
  arcDecay: 0.85,
  /** Recalled items: base + share of the best match's score. */
  passage: [0.3, 0.55],
  fact: [0.25, 0.55],
  world: [0.3, 0.5],
  worldUnmatched: 0.2,
  other: 0.15,
} as const;

/** Tokens added per item for its heading or bullet in the prompt. */
const ITEM_OVERHEAD = 8;

/** The end of chapter `chapter - 1`, or [] for the first chapter. */
export function previousChapter(
  chapter: number,
  previousText: string | undefined,
  unit: LengthUnit,
  language: string,
): { number: number; tail: string }[] {
  if (chapter <= 1 || previousText === undefined) return [];
  return [
    { number: chapter - 1, tail: tailText(previousText, PREVIOUS_TAIL_LENGTH, unit, language) },
  ];
}

export function composeContext(input: ComposeInput): ComposedContext {
  const { bible, state, intent, language } = input;
  const collator = new Intl.Collator(language, { sensitivity: "accent", usage: "search" });
  const same = (a: string, b: string) => collator.compare(a, b) === 0;

  // The cast: characters the plan names (by id, name or alias); everyone if it names none.
  const named = intent.characters.length > 0;
  const characters: CharacterContext[] = [];
  const seen = new Set<string>();
  const add = (character: Character | undefined, card: BibleCard | undefined) => {
    const id = character?.id ?? card?.id;
    if (id === undefined || seen.has(id)) return;
    seen.add(id);
    characters.push(characterContext(state, character, card));
  };
  const findCard = (c: { id: string; name: string }) =>
    bible.characters.find((card) => card.id === c.id || same(card.name, c.name));

  if (named) {
    for (const ref of intent.characters) {
      const character = state.characters.find(
        (c) => c.id === ref || same(c.name, ref) || c.aliases.some((alias) => same(alias, ref)),
      );
      const card = character
        ? findCard(character)
        : bible.characters.find(
            (c) => c.id === ref || same(c.name, ref) || c.aliases.some((a) => same(a, ref)),
          );
      add(character, card);
    }
  } else {
    for (const character of state.characters) add(character, findCard(character));
    for (const card of bible.characters) add(undefined, card);
  }

  // Threads the plan advances first, then every other unresolved thread.
  const threads: ThreadContext[] = [];
  const planned = state.threads.filter((thread) => intent.threads.includes(thread.id));
  const open = state.threads.filter(
    (thread) => thread.status === "open" || thread.status === "progressing",
  );
  for (const thread of [...planned, ...open]) {
    if (threads.some((known) => known.id === thread.id)) continue;
    threads.push({
      id: thread.id,
      title: thread.title,
      status: thread.status,
      payoffs: thread.payoff ? [thread.payoff] : [],
      notes: thread.notes.map((note) => note.text),
    });
  }

  const protectedParts = {
    style: bible.style,
    rules: bible.rules,
    characters,
    threads,
    previous: input.previous,
  };
  const query = chapterQuery(intent, state);
  const { recalled, values } = compressibleValues(input, query, seen);
  const compressible = compressibleItems(input, query, recalled, values);
  const estimate = input.budget?.estimate;
  const protectedTokens = estimate ? estimate(flatten(protectedParts)) : 0;
  const limit = input.budget?.limits.limit;
  const keep = selectWithin(
    compressible,
    limit === undefined ? Infinity : limit - protectedTokens,
    estimate,
  );

  const kept = emptyCounts();
  const dropped = emptyCounts();
  let keptTokens = 0;
  for (const item of compressible) {
    if (keep.has(item)) {
      kept[item.part]++;
      keptTokens += item.tokens;
    } else {
      dropped[item.part]++;
    }
  }
  const pick = <T>(part: CompressiblePart, values: readonly T[]): T[] =>
    compressible
      .filter((item) => item.part === part && keep.has(item))
      .sort((a, b) => a.order - b.order)
      .map((item) => values[item.index] as T);
  const group = <T>(items: T[]): Group<T>[] => (items.length > 0 ? [{ items }] : []);

  return {
    ...protectedParts,
    world: pick("world", values.world),
    story: {
      book: pick("book", values.book),
      arcs: group(pick("arcs", values.arcs)),
      chapters: group(pick("chapters", values.chapters)),
    },
    recalled: group(pick("recalled", values.recalled)),
    facts: group(pick("facts", values.facts)),
    others: group(pick("others", values.others)),
    budget: {
      ...input.budget?.limits,
      used: protectedTokens + keptTokens,
      protected: protectedTokens,
      overLimit: limit !== undefined && protectedTokens > limit,
      kept,
      dropped,
    },
  };
}

interface Candidate {
  part: CompressiblePart;
  /** Index into the part's values. */
  index: number;
  /** Position in the prompt (story order). */
  order: number;
  score: number;
  tokens: number;
}

function emptyCounts(): Record<CompressiblePart, number> {
  return { book: 0, arcs: 0, chapters: 0, recalled: 0, facts: 0, world: 0, others: 0 };
}

/** The values each compressible part can show, before the budget is applied. */
function compressibleValues(input: ComposeInput, query: string, cast: ReadonlySet<string>) {
  const { state, bible } = input;
  const { summaries } = state;
  const placeName = (id: string | null) =>
    id === null ? NONE : (state.facts.locations.find((l) => l.id === id)?.name ?? id);
  const recalled = input.memory?.recall(query, {
    passages: input.recall?.passages ?? 0,
    facts: input.recall?.facts ?? 0,
    skip: input.previous,
    castIds: [...cast],
  }) ?? { passages: [], facts: [] };

  const chapters = [...summaries.chapters].sort((a, b) => a.chapter - b.chapter);
  const arcs = [...summaries.arcs].sort((a, b) => a.from - b.from);
  return {
    recalled,
    values: {
      book: summaries.book === null ? [] : [summaries.book],
      arcs: arcs.map((arc) => ({
        titles: arc.title === null ? [] : [arc.title],
        from: arc.from,
        to: arc.to,
        summary: arc.summary,
      })),
      chapters: chapters.map((c) => ({ chapter: c.chapter, summary: c.summary })),
      recalled: recalled.passages.map((p) => ({ chapter: p.chapter, text: p.text })),
      facts: recalled.facts.map((f): FactContext => ({
        kind: f.kind,
        chapter: f.chapter,
        subjects: f.subjects.length > 0 ? f.subjects.join(", ") : NONE,
        when: f.when,
        text: f.text,
      })),
      world: bible.world.map((card) => ({ id: card.id, name: card.name, text: card.text })),
      others: state.characters
        .filter((c) => !cast.has(c.id))
        .map((c) => ({
          id: c.id,
          name: c.name,
          status: c.status,
          location: placeName(c.location),
        })),
    },
  };
}

/** Every compressible item with its relevance and size. */
type Values = ReturnType<typeof compressibleValues>;

function compressibleItems(
  input: ComposeInput,
  query: string,
  recalled: Values["recalled"],
  values: Values["values"],
): Candidate[] {
  const estimate = input.budget?.estimate ?? (() => 0);
  const items: Candidate[] = [];
  const add = (
    part: CompressiblePart,
    index: number,
    order: number,
    score: number,
    value: unknown,
  ) => {
    const text = flatten(value);
    items.push({ part, index, order, score, tokens: estimate(text) + ITEM_OVERHEAD });
  };
  const share = (score: number, best: number) => (best > 0 ? score / best : 0);

  values.book.forEach((book, i) => add("book", i, i, RELEVANCE.book, book));

  const arcCount = values.arcs.length;
  values.arcs.forEach((arc, i) =>
    add("arcs", i, i, RELEVANCE.arc * RELEVANCE.arcDecay ** (arcCount - 1 - i), arc),
  );

  const lastChapter = values.chapters.at(-1)?.chapter ?? 0;
  const coveredTo = values.arcs.reduce((end, arc) => Math.max(end, arc.to), 0);
  values.chapters.forEach((c, i) => {
    const recency = RELEVANCE.chapter * RELEVANCE.chapterDecay ** (lastChapter - c.chapter);
    add("chapters", i, i, c.chapter <= coveredTo ? recency * RELEVANCE.coveredByArc : recency, c);
  });

  const bestPassage = recalled.passages[0]?.score ?? 0;
  recalled.passages.forEach((p, i) => {
    const [base, weight] = RELEVANCE.passage;
    add(
      "recalled",
      i,
      p.chapter * 1e6 + i,
      base + weight * share(p.score, bestPassage),
      values.recalled[i],
    );
  });
  const bestFact = recalled.facts[0]?.score ?? 0;
  recalled.facts.forEach((f, i) => {
    const [base, weight] = RELEVANCE.fact;
    add("facts", i, f.chapter * 1e6 + i, base + weight * share(f.score, bestFact), values.facts[i]);
  });

  // World cards: the ones that match the plan first; all of them while the budget allows.
  const cards = new Bm25Index<number>(createTokenizer(input.language));
  values.world.forEach((card, i) => cards.add(i, `${card.name}\n${card.text}`));
  const matches = new Map(
    cards.search(query, values.world.length).map((hit) => [hit.item, hit.score]),
  );
  const bestCard = Math.max(0, ...matches.values());
  values.world.forEach((card, i) => {
    const match = matches.get(i);
    const [base, weight] = RELEVANCE.world;
    add(
      "world",
      i,
      i,
      match === undefined ? RELEVANCE.worldUnmatched : base + weight * share(match, bestCard),
      card,
    );
  });

  values.others.forEach((other, i) => add("others", i, i, RELEVANCE.other, other));
  return items;
}

/** The most relevant items that fit in `room` tokens. Smaller items fill gaps left by big ones. */
function selectWithin(
  items: readonly Candidate[],
  room: number,
  estimate: TokenEstimator | undefined,
): Set<Candidate> {
  if (estimate === undefined || room === Infinity) return new Set(items);
  const keep = new Set<Candidate>();
  let left = room;
  for (const item of [...items].sort((a, b) => b.score - a.score)) {
    if (item.tokens > left) continue;
    keep.add(item);
    left -= item.tokens;
  }
  return keep;
}

/** All the text in a value, for the token estimate. */
function flatten(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(flatten).join("\n");
  if (value !== null && typeof value === "object")
    return Object.values(value).map(flatten).join("\n");
  return "";
}

function characterContext(
  state: StoryState,
  character: Character | undefined,
  card: BibleCard | undefined,
): CharacterContext {
  const placeName = (id: string | null) =>
    id === null ? NONE : (state.facts.locations.find((l) => l.id === id)?.name ?? id);
  const objectName = (id: string) => state.facts.objects.find((o) => o.id === id)?.name ?? id;
  const carries = character?.inventory.map((item) => objectName(item.object)) ?? [];
  return {
    id: character?.id ?? card?.id ?? "",
    name: character?.name ?? card?.name ?? "",
    card: card?.text ?? "",
    status: character?.status ?? NONE,
    location: character ? placeName(character.location) : NONE,
    mood: character?.emotion?.state ?? NONE,
    carries: carries.length > 0 ? carries.join(", ") : NONE,
    knows: character?.knowledge.map((k) => k.fact) ?? [],
  };
}

/** The last whole sentences of `text`, about `length` units long. */
export function tailText(text: string, length: number, unit: LengthUnit, language: string): string {
  const sentences = [
    ...new Intl.Segmenter(language, { granularity: "sentence" }).segment(text.normalize("NFC")),
  ].map((s) => s.segment);
  let total = 0;
  let start = sentences.length;
  while (start > 0 && total < length) {
    start--;
    total += countLength(sentences[start] ?? "", unit, language);
  }
  return sentences.slice(start).join("").trim();
}

/** Compact lists of the state for prompts (planner, observer). */
export function stateForPrompt(state: StoryState) {
  const placeName = (id: string | null) =>
    id === null ? NONE : (state.facts.locations.find((l) => l.id === id)?.name ?? id);
  const objectName = (id: string) => state.facts.objects.find((o) => o.id === id)?.name ?? id;
  const join = (items: string[]) => (items.length > 0 ? items.join(", ") : NONE);
  return {
    lastChapter: state.lastChapter,
    characters: state.characters.map((c) => ({
      id: c.id,
      name: c.name,
      aliases: join(c.aliases),
      status: c.status,
      location: placeName(c.location),
      carries: join(c.inventory.map((item) => objectName(item.object))),
    })),
    objects: state.facts.objects.map((o) => ({
      id: o.id,
      name: o.name,
      status: o.status,
      holder: holderOf(state, o.id)?.name ?? NONE,
      location: placeName(o.location),
    })),
    locations: state.facts.locations.map((l) => ({
      id: l.id,
      name: l.name,
      parent: placeName(l.parent),
    })),
    threads: state.threads.map((th) => ({
      id: th.id,
      title: th.title,
      status: th.status,
      lastAdvancedIn: th.lastAdvancedIn,
    })),
    openThreads: state.threads
      .filter((th) => th.status === "open" || th.status === "progressing")
      .map((th) => ({
        id: th.id,
        title: th.title,
        status: th.status,
        lastAdvancedIn: th.lastAdvancedIn,
      })),
    rules: state.facts.rules.map((r) => ({ id: r.id, rule: r.rule })),
  };
}
