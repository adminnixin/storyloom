/**
 * Applies a delta to a state. Pure: takes (state, delta) and returns a new state; the input
 * is never changed. Every operation is checked against the state as it is at that point,
 * so the operations of one chapter must be in story order.
 *
 * If any operation has an error, nothing is applied: `ok` is false and `state` is the input.
 */
import type { CustomFieldType, CustomTypeConfig } from "../config/schema.ts";
import type { MessageVars } from "../i18n/index.ts";
import type { DeltaOperation, EntityType, StateDelta } from "./delta.ts";
import { hasErrors, type StateIssue } from "./issues.ts";
import { validateState } from "./integrity.ts";
import type {
  Character,
  CustomRecord,
  CustomValue,
  Location,
  StoryObject,
  StoryState,
  Thread,
} from "./schema.ts";

export interface ApplyOptions {
  /** The book's language; used to compare names and ids. */
  language: string;
  customTypes?: Readonly<Record<string, CustomTypeConfig>>;
  /** When supplied, each evidence quote must occur in this chapter (NFC/whitespace normalized). */
  evidenceText?: string;
}

export interface ApplyResult {
  ok: boolean;
  state: StoryState;
  issues: StateIssue[];
}

const MAX_ID_LENGTH = 80;

export function applyDelta(
  state: StoryState,
  delta: StateDelta,
  options: ApplyOptions,
): ApplyResult {
  const ctx = new Context(structuredClone(state), delta.chapter, options);
  const source =
    options.evidenceText === undefined ? undefined : normalizeEvidence(options.evidenceText);

  const expected = state.lastChapter + 1;
  const initialSetup = delta.chapter === 0 && state.lastChapter === 0;
  if (delta.chapter !== expected && !initialSetup)
    ctx.error("state.issue.chapterOrder", {
      chapter: delta.chapter,
      last: state.lastChapter,
      expected,
    });

  delta.operations.forEach((raw, index) => {
    const op = normalizeText(raw);
    ctx.begin(index, op.evidence);
    if (op.evidence.trim() === "") ctx.warn("state.issue.missingEvidence", {});
    if (
      source !== undefined &&
      (!normalizeEvidence(op.evidence) || !source.includes(normalizeEvidence(op.evidence)))
    )
      ctx.error("state.issue.evidenceNotFound", {});
    applyOperation(ctx, op);
  });

  ctx.state.lastChapter = Math.max(state.lastChapter, delta.chapter);
  ctx.issues.push(...validateState(ctx.state, options.customTypes));
  const ok = !hasErrors(ctx.issues);
  return { ok, state: ok ? ctx.state : state, issues: ctx.issues };
}

function normalizeEvidence(text: string): string {
  return text.normalize("NFC").replace(/\s+/gu, " ").trim();
}

function applyOperation(ctx: Context, op: DeltaOperation): void {
  if (op.op === "remove") return removeEntity(ctx, op);
  switch (op.type) {
    case "character":
      return op.op === "add" ? addCharacter(ctx, op) : updateCharacter(ctx, op);
    case "object":
      return op.op === "add" ? addObject(ctx, op) : updateObject(ctx, op);
    case "location":
      return op.op === "add" ? addLocation(ctx, op) : updateLocation(ctx, op);
    case "thread":
      return op.op === "add" ? addThread(ctx, op) : updateThread(ctx, op);
    case "event":
      return addEvent(ctx, op);
    case "rule":
      return addRule(ctx, op);
    case "note":
      return addNote(ctx, op);
    case "custom":
      return op.op === "add" ? addCustom(ctx, op) : updateCustom(ctx, op);
  }
}

type Op<T extends DeltaOperation["type"], O extends DeltaOperation["op"]> = Extract<
  DeltaOperation,
  { type: T; op: O }
>;

// ---- characters -------------------------------------------------------------------------

function addCharacter(ctx: Context, op: Op<"character", "add">): void {
  const id = ctx.newId(op.id, "character", ctx.state.characters);
  const location = op.location === null ? null : ctx.findLocation(op.location)?.id;
  if (id === undefined || location === undefined) return;
  ctx.state.characters.push({
    id,
    name: op.name.trim() || id,
    aliases: unique(
      ctx,
      op.aliases.filter((alias) => alias.trim() !== ""),
    ),
    status: op.status,
    statusSince: ctx.chapter,
    location,
    knowledge: [],
    inventory: [],
    relationships: [],
    emotion: op.emotion ? { state: op.emotion, since: ctx.chapter } : null,
    introducedIn: ctx.chapter,
    lastSeenIn: ctx.chapter,
  });
}

function updateCharacter(ctx: Context, op: Op<"character", "update">): void {
  const character = ctx.findCharacter(op.id);
  if (!character) return;

  const acts =
    op.location !== null ||
    op.emotion !== null ||
    op.learns.length > 0 ||
    op.gains.length > 0 ||
    op.loses.length > 0 ||
    op.relationships.length > 0;
  const revived = op.status !== null && op.status !== "dead";
  if (character.status === "dead" && acts && !revived) {
    ctx.error("state.issue.deadCharacterActs", {
      name: character.name,
      chapter: character.statusSince,
    });
    return;
  }

  if (op.name !== null && op.name.trim() !== "") character.name = op.name.trim();
  for (const alias of op.addAliases) {
    if (alias.trim() !== "" && !character.aliases.some((known) => ctx.same(known, alias)))
      character.aliases.push(alias.trim());
  }
  if (op.status !== null && op.status !== character.status) {
    character.status = op.status;
    character.statusSince = ctx.chapter;
  }
  if (op.location !== null) {
    const location = ctx.findLocation(op.location);
    if (location) character.location = location.id;
  }
  if (op.emotion !== null) character.emotion = { state: op.emotion, since: ctx.chapter };

  for (const { fact, source } of op.learns) {
    if (character.knowledge.some((known) => ctx.same(known.fact, fact))) {
      ctx.warn("state.issue.duplicateKnowledge", { name: character.name, fact });
      continue;
    }
    character.knowledge.push({ fact, since: ctx.chapter, source });
  }

  for (const raw of op.gains) {
    const object = ctx.findObject(raw);
    if (!object) continue;
    if (object.status !== "present") {
      ctx.error("state.issue.objectUnavailable", { object: object.name, status: object.status });
      continue;
    }
    const holder = holderOf(ctx.state, object.id);
    if (holder === character) {
      ctx.warn("state.issue.alreadyHolding", { name: character.name, object: object.name });
      continue;
    }
    // Code owns the truth: taking an object from someone moves it.
    if (holder) holder.inventory = holder.inventory.filter((item) => item.object !== object.id);
    character.inventory.push({ object: object.id, since: ctx.chapter });
  }

  for (const raw of op.loses) {
    const object = ctx.findObject(raw);
    if (!object) continue;
    if (!character.inventory.some((item) => item.object === object.id)) {
      ctx.error("state.issue.notHolding", { name: character.name, object: object.name });
      continue;
    }
    character.inventory = character.inventory.filter((item) => item.object !== object.id);
  }

  for (const relation of op.relationships) {
    const other = ctx.findCharacter(relation.with);
    if (!other) continue;
    if (other === character) {
      ctx.error("state.issue.selfRelationship", { name: character.name });
      continue;
    }
    character.relationships = character.relationships.filter((known) => known.with !== other.id);
    character.relationships.push({
      with: other.id,
      kind: relation.kind,
      note: relation.note,
      since: ctx.chapter,
    });
  }

  character.lastSeenIn = ctx.chapter;
}

// ---- objects and locations --------------------------------------------------------------

function addObject(ctx: Context, op: Op<"object", "add">): void {
  const id = ctx.newId(op.id, "object", ctx.state.facts.objects);
  const location = op.location === null ? null : ctx.findLocation(op.location)?.id;
  const holder = op.holder === null ? null : ctx.findCharacter(op.holder);
  if (id === undefined || location === undefined || holder === undefined) return;
  ctx.state.facts.objects.push({
    id,
    name: op.name.trim() || id,
    status: op.status,
    location,
    note: op.note,
    introducedIn: ctx.chapter,
  });
  if (holder && op.status === "present") holder.inventory.push({ object: id, since: ctx.chapter });
}

function updateObject(ctx: Context, op: Op<"object", "update">): void {
  const object = ctx.findObject(op.id);
  if (!object) return;
  if (op.name !== null && op.name.trim() !== "") object.name = op.name.trim();
  if (op.note !== null) object.note = op.note;
  if (op.location !== null) {
    const location = ctx.findLocation(op.location);
    if (location) object.location = location.id;
  }
  if (op.status !== null) {
    object.status = op.status;
    // A lost, destroyed or used-up object is no longer carried by anyone.
    const holder = holderOf(ctx.state, object.id);
    if (op.status !== "present" && holder)
      holder.inventory = holder.inventory.filter((item) => item.object !== object.id);
  }
}

function addLocation(ctx: Context, op: Op<"location", "add">): void {
  const id = ctx.newId(op.id, "location", ctx.state.facts.locations);
  const parent = op.parent === null ? null : ctx.findLocation(op.parent)?.id;
  if (id === undefined || parent === undefined) return;
  ctx.state.facts.locations.push({
    id,
    name: op.name.trim() || id,
    description: op.description,
    parent,
    introducedIn: ctx.chapter,
  });
}

function updateLocation(ctx: Context, op: Op<"location", "update">): void {
  const location = ctx.findLocation(op.id);
  if (!location) return;
  if (op.name !== null && op.name.trim() !== "") location.name = op.name.trim();
  if (op.description !== null) location.description = op.description;
  if (op.parent !== null) {
    const parent = ctx.findLocation(op.parent);
    if (!parent) return;
    if (createsCycle(ctx.state.facts.locations, location.id, parent.id)) {
      ctx.error("state.issue.locationCycle", { id: location.id });
      return;
    }
    location.parent = parent.id;
  }
}

// ---- threads, events, rules, notes ------------------------------------------------------

function addThread(ctx: Context, op: Op<"thread", "add">): void {
  const id = ctx.newId(op.id, "thread", ctx.state.threads);
  if (id === undefined) return;
  ctx.state.threads.push({
    id,
    title: op.title.trim() || id,
    status: "open",
    introducedIn: ctx.chapter,
    lastAdvancedIn: ctx.chapter,
    payoff: op.payoff,
    notes: [],
  });
}

function updateThread(ctx: Context, op: Op<"thread", "update">): void {
  const thread = ctx.find(ctx.state.threads, op.id, "thread");
  if (!thread) return;
  const closed = thread.status === "resolved" || thread.status === "abandoned";
  const reopens = op.status === "open" || op.status === "progressing";
  if (closed && !reopens) {
    ctx.error("state.issue.threadClosed", { title: thread.title, status: thread.status });
    return;
  }
  if (closed) ctx.warn("state.issue.threadReopened", { title: thread.title });
  if (op.status !== null) thread.status = op.status;
  if (op.title !== null && op.title.trim() !== "") thread.title = op.title.trim();
  if (op.payoff !== null) thread.payoff = op.payoff;
  if (op.note !== null && op.note.trim() !== "")
    thread.notes.push({ chapter: ctx.chapter, text: op.note });
  thread.lastAdvancedIn = ctx.chapter;
}

function addEvent(ctx: Context, op: Op<"event", "add">): void {
  const id = ctx.newId(op.id, "event", ctx.state.timeline);
  const location = op.location === null ? null : ctx.findLocation(op.location)?.id;
  const participants: string[] = [];
  for (const raw of op.participants) {
    const character = ctx.findCharacter(raw);
    if (!character) continue;
    if (character.status === "dead" && character.statusSince < ctx.chapter) {
      ctx.error("state.issue.deadCharacterActs", {
        name: character.name,
        chapter: character.statusSince,
      });
      continue;
    }
    if (!participants.includes(character.id)) participants.push(character.id);
    character.lastSeenIn = ctx.chapter;
  }
  if (id === undefined || location === undefined) return;
  ctx.state.timeline.push({
    id,
    chapter: ctx.chapter,
    when: op.when,
    summary: op.summary,
    participants,
    location,
  });
}

function addRule(ctx: Context, op: Op<"rule", "add">): void {
  const id = ctx.newId(op.id, "rule", ctx.state.facts.rules);
  if (id !== undefined) ctx.state.facts.rules.push({ id, rule: op.rule, since: ctx.chapter });
}

function addNote(ctx: Context, op: Op<"note", "add">): void {
  const id = ctx.newId(op.id, "note", ctx.state.facts.notes);
  if (id === undefined) return;
  const subjects = op.subjects.map((subject) => {
    const known = findAnyId(ctx.state, normalizeId(subject));
    if (!known) ctx.warn("state.issue.unknownSubject", { id: subject });
    return known ?? normalizeId(subject);
  });
  ctx.state.facts.notes.push({ id, text: op.text, subjects, since: ctx.chapter });
}

// ---- custom types -----------------------------------------------------------------------

function addCustom(ctx: Context, op: Op<"custom", "add">): void {
  const config = ctx.customType(op.customType);
  if (!config) return;
  const records = (ctx.state.facts.custom[op.customType] ??= []);
  const id = ctx.newId(op.id, "custom", records);
  const fields = ctx.customFields(op.customType, config, op.fields);
  if (id === undefined || fields === undefined) return;
  records.push({ id, name: op.name, fields, since: ctx.chapter, updatedIn: ctx.chapter });
}

function updateCustom(ctx: Context, op: Op<"custom", "update">): void {
  const config = ctx.customType(op.customType);
  if (!config) return;
  const record = ctx.find(ctx.state.facts.custom[op.customType] ?? [], op.id, "custom");
  const fields = ctx.customFields(op.customType, config, op.fields);
  if (!record || fields === undefined) return;
  if (op.name !== null) record.name = op.name;
  record.fields = { ...record.fields, ...fields };
  record.updatedIn = ctx.chapter;
}

// ---- remove -----------------------------------------------------------------------------

function removeEntity(ctx: Context, op: Extract<DeltaOperation, { op: "remove" }>): void {
  const { state } = ctx;
  const drop = <T extends { id: string }>(list: T[], type: EntityType): T[] | undefined => {
    const found = ctx.find(list, op.id, type);
    return found ? list.filter((item) => item !== found) : undefined;
  };
  const refused = (id: string, refs: string[]): boolean => {
    if (refs.length === 0) return false;
    ctx.error("state.issue.stillReferenced", { id, refs: refs.join(", ") });
    return true;
  };

  switch (op.type) {
    case "character": {
      const character = ctx.findCharacter(op.id);
      if (!character) return;
      const refs = [
        ...state.characters
          .filter((other) => other.relationships.some((r) => r.with === character.id))
          .map((other) => other.id),
        ...state.timeline.filter((e) => e.participants.includes(character.id)).map((e) => e.id),
      ];
      if (!refused(character.id, refs))
        state.characters = state.characters.filter((c) => c !== character);
      return;
    }
    case "location": {
      const location = ctx.findLocation(op.id);
      if (!location) return;
      const using = (item: { id: string; location?: string | null; parent?: string | null }) =>
        item.location === location.id || item.parent === location.id;
      const refs = [
        ...state.characters.filter(using),
        ...state.facts.objects.filter(using),
        ...state.timeline.filter(using),
        ...state.facts.locations.filter(using),
      ].map((item) => item.id);
      if (!refused(location.id, refs))
        state.facts.locations = state.facts.locations.filter((l) => l !== location);
      return;
    }
    case "object": {
      const kept = drop(state.facts.objects, "object");
      if (!kept) return;
      const removed = new Set(
        state.facts.objects.filter((o) => !kept.includes(o)).map((o) => o.id),
      );
      state.facts.objects = kept;
      for (const character of state.characters)
        character.inventory = character.inventory.filter((item) => !removed.has(item.object));
      return;
    }
    case "thread": {
      const kept = drop(state.threads, "thread");
      if (kept) state.threads = kept;
      return;
    }
    case "event": {
      const kept = drop(state.timeline, "event");
      if (kept) state.timeline = kept;
      return;
    }
    case "rule": {
      const kept = drop(state.facts.rules, "rule");
      if (kept) state.facts.rules = kept;
      return;
    }
    case "note": {
      const kept = drop(state.facts.notes, "note");
      if (kept) state.facts.notes = kept;
      return;
    }
    case "custom": {
      const customType = op.customType ?? "";
      if (!ctx.customType(customType)) return;
      const kept = drop(state.facts.custom[customType] ?? [], "custom");
      if (kept) state.facts.custom[customType] = kept;
      return;
    }
  }
}

// ---- helpers ----------------------------------------------------------------------------

class Context {
  readonly state: StoryState;
  readonly chapter: number;
  readonly issues: StateIssue[] = [];
  readonly #options: ApplyOptions;
  readonly #collator: Intl.Collator;
  #op: number | undefined;
  #evidence: string | undefined;

  constructor(state: StoryState, chapter: number, options: ApplyOptions) {
    this.state = state;
    this.chapter = chapter;
    this.#options = options;
    // Accent-sensitive, case-insensitive: "Mira" matches "mira" but "José" is not "Jose".
    this.#collator = new Intl.Collator(options.language, {
      sensitivity: "accent",
      usage: "search",
    });
  }

  begin(op: number, evidence: string): void {
    this.#op = op;
    this.#evidence = evidence;
  }

  error(messageKey: string, vars: MessageVars): void {
    this.#push("error", messageKey, vars);
  }

  warn(messageKey: string, vars: MessageVars): void {
    this.#push("warning", messageKey, vars);
  }

  #push(severity: StateIssue["severity"], messageKey: string, vars: MessageVars): void {
    this.issues.push({
      severity,
      messageKey,
      vars,
      ...(this.#op === undefined ? {} : { op: this.#op }),
      ...(this.#evidence ? { evidence: this.#evidence } : {}),
    });
  }

  same(a: string, b: string): boolean {
    return this.#collator.compare(a.trim(), b.trim()) === 0;
  }

  /** Checks an id for a new entity: usable and not taken. */
  newId(raw: string, type: EntityType, existing: readonly { id: string }[]): string | undefined {
    const id = normalizeId(raw);
    if (id === "" || id.length > MAX_ID_LENGTH) {
      this.error("state.issue.invalidId", { id: raw });
      return undefined;
    }
    if (id !== raw) this.warn("state.issue.idNormalized", { given: raw, used: id });
    if (existing.some((item) => this.same(item.id, id))) {
      this.error("state.issue.duplicateId", { type, id });
      return undefined;
    }
    return id;
  }

  /** Finds by exact id, then by id ignoring case; reports an error when nothing matches. */
  find<T extends { id: string }>(list: readonly T[], raw: string, type: EntityType): T | undefined {
    const id = normalizeId(raw);
    const exact = list.find((item) => item.id === id);
    if (exact) return exact;
    const loose = list.filter((item) => this.same(item.id, id));
    if (loose.length === 1 && loose[0]) {
      this.warn("state.issue.idNormalized", { given: raw, used: loose[0].id });
      return loose[0];
    }
    this.error("state.issue.unknownId", { type, id: raw });
    return undefined;
  }

  /** Characters can also be found by name or alias, since models often write those. */
  findCharacter(raw: string): Character | undefined {
    const id = normalizeId(raw);
    const { characters } = this.state;
    const byId =
      characters.find((c) => c.id === id) ?? only(characters.filter((c) => this.same(c.id, id)));
    const match =
      byId ??
      only(
        characters.filter(
          (c) => this.same(c.name, raw) || c.aliases.some((alias) => this.same(alias, raw)),
        ),
      );
    if (match) {
      if (match.id !== raw) this.warn("state.issue.idNormalized", { given: raw, used: match.id });
      return match;
    }
    this.error("state.issue.unknownId", { type: "character", id: raw });
    return undefined;
  }

  findObject(raw: string): StoryObject | undefined {
    return this.find(this.state.facts.objects, raw, "object");
  }

  findLocation(raw: string): Location | undefined {
    return this.find(this.state.facts.locations, raw, "location");
  }

  customType(name: string): CustomTypeConfig | undefined {
    const config = this.#options.customTypes?.[name];
    if (!config) this.error("state.issue.unknownCustomType", { customType: name });
    return config;
  }

  customFields(
    customType: string,
    config: CustomTypeConfig,
    fields: readonly { key: string; value: string }[],
  ): Record<string, CustomValue> | undefined {
    const result: Record<string, CustomValue> = {};
    let ok = true;
    for (const { key, value } of fields) {
      const type = config.fields[key];
      if (type === undefined) {
        this.error("state.issue.unknownField", { customType, field: key });
        ok = false;
        continue;
      }
      const coerced = coerceField(value, type);
      if (coerced === undefined) {
        this.error("state.issue.badFieldValue", { field: key, expected: type, value });
        ok = false;
        continue;
      }
      result[key] = coerced;
    }
    return ok ? result : undefined;
  }
}

function only<T>(items: readonly T[]): T | undefined {
  return items.length === 1 ? items[0] : undefined;
}

function unique(ctx: Context, values: readonly string[]): string[] {
  const result: string[] = [];
  for (const value of values) {
    if (!result.some((known) => ctx.same(known, value))) result.push(value.trim());
  }
  return result;
}

/** Ids keep letters, marks and digits of any script; spaces become dashes. */
export function normalizeId(raw: string): string {
  return raw
    .normalize("NFC")
    .trim()
    .replace(/\s+/gu, "-")
    .replace(/[^\p{L}\p{M}\p{N}_.-]/gu, "")
    .replace(/^[._-]+/u, "");
}

export function holderOf(state: StoryState, objectId: string): Character | undefined {
  return state.characters.find((character) =>
    character.inventory.some((item) => item.object === objectId),
  );
}

function createsCycle(locations: readonly Location[], id: string, parentId: string): boolean {
  const byId = new Map(locations.map((location) => [location.id, location]));
  let current: string | null = parentId;
  const seen = new Set<string>();
  while (current !== null && !seen.has(current)) {
    if (current === id) return true;
    seen.add(current);
    current = byId.get(current)?.parent ?? null;
  }
  return false;
}

function findAnyId(state: StoryState, id: string): string | undefined {
  const lists: readonly { id: string }[][] = [
    state.characters,
    state.threads,
    state.timeline,
    state.facts.objects,
    state.facts.locations,
    state.facts.rules,
    state.facts.notes,
    ...Object.values(state.facts.custom),
  ];
  for (const list of lists) {
    const found = list.find((item) => item.id === id);
    if (found) return found.id;
  }
  return undefined;
}

/** Converts a custom field from text. Lists accept JSON or commas (also "，" and "、"). */
export function coerceField(value: string, type: CustomFieldType): CustomValue | undefined {
  const trimmed = value.trim();
  switch (type) {
    case "text":
      return value;
    case "number": {
      const number = Number(trimmed);
      return trimmed !== "" && Number.isFinite(number) ? number : undefined;
    }
    case "boolean":
      if (/^true$/iu.test(trimmed)) return true;
      if (/^false$/iu.test(trimmed)) return false;
      return undefined;
    case "list": {
      if (trimmed.startsWith("[")) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string"))
            return parsed;
        } catch {
          return undefined;
        }
        return undefined;
      }
      return trimmed
        .split(/[,，、]/u)
        .map((item) => item.trim())
        .filter((item) => item !== "");
    }
  }
}

/** NFC-normalizes every string in a value. */
function normalizeText<T>(value: T): T {
  if (typeof value === "string") return value.normalize("NFC") as T;
  if (Array.isArray(value)) return value.map((item: unknown) => normalizeText(item)) as T;
  if (value !== null && typeof value === "object") {
    const copy: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) copy[key] = normalizeText(child);
    return copy as T;
  }
  return value;
}

export type { CustomRecord, Thread };
