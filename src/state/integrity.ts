/**
 * Checks a whole state for broken links and impossible facts. Used after `state edit`
 * and when loading, since a hand-edited file can break things a delta never could.
 */
import type { CustomTypeConfig } from "../config/schema.ts";
import type { MessageVars } from "../i18n/index.ts";
import { coerceField } from "./apply.ts";
import type { EntityType } from "./delta.ts";
import type { StateIssue } from "./issues.ts";
import { storyStateSchema, type StoryState } from "./schema.ts";

/** Validate the complete candidate before it can become the persisted state. */
export function validateState(
  state: StoryState,
  customTypes: Readonly<Record<string, CustomTypeConfig>> = {},
): StateIssue[] {
  const parsed = storyStateSchema.safeParse(state);
  if (!parsed.success)
    return parsed.error.issues.map((issue) => ({
      severity: "error",
      messageKey: "state.error.schema",
      vars: { path: issue.path.map(String).join(".") || "$", detail: issue.message },
    }));
  return checkIntegrity(parsed.data, customTypes);
}

export function checkIntegrity(
  state: StoryState,
  customTypes: Readonly<Record<string, CustomTypeConfig>> = {},
): StateIssue[] {
  const issues: StateIssue[] = [];
  const error = (messageKey: string, vars: MessageVars) =>
    issues.push({ severity: "error", messageKey, vars });
  const warn = (messageKey: string, vars: MessageVars) =>
    issues.push({ severity: "warning", messageKey, vars });

  const { characters, threads, timeline, facts } = state;
  const ids = {
    character: new Set(characters.map((c) => c.id)),
    object: new Set(facts.objects.map((o) => o.id)),
    location: new Set(facts.locations.map((l) => l.id)),
  };

  const duplicates = (type: EntityType, list: readonly { id: string }[]) => {
    const seen = new Set<string>();
    for (const { id } of list) {
      if (seen.has(id)) error("state.issue.duplicateId", { type, id });
      seen.add(id);
    }
  };
  duplicates("character", characters);
  duplicates("object", facts.objects);
  duplicates("location", facts.locations);
  duplicates("thread", threads);
  duplicates("event", timeline);
  duplicates("rule", facts.rules);
  duplicates("note", facts.notes);
  for (const records of Object.values(facts.custom)) duplicates("custom", records);

  const link = (type: EntityType, id: string, refType: keyof typeof ids, ref: string | null) => {
    if (ref !== null && !ids[refType].has(ref))
      error("state.issue.danglingRef", { type, id, refType, ref });
  };
  const notFuture = (type: EntityType, id: string, chapter: number) => {
    if (chapter > state.lastChapter)
      error("state.issue.futureChapter", { type, id, chapter, last: state.lastChapter });
  };

  const holders = new Map<string, string[]>();
  for (const character of characters) {
    link("character", character.id, "location", character.location);
    notFuture("character", character.id, character.introducedIn);
    for (const item of character.inventory) {
      link("character", character.id, "object", item.object);
      holders.set(item.object, [...(holders.get(item.object) ?? []), character.name]);
    }
    for (const relation of character.relationships) {
      link("character", character.id, "character", relation.with);
      if (relation.with === character.id)
        error("state.issue.selfRelationship", { name: character.name });
    }
  }
  for (const [objectId, names] of holders) {
    if (names.length > 1)
      error("state.issue.heldTwice", { object: objectId, holders: names.join(", ") });
    const object = facts.objects.find((o) => o.id === objectId);
    if (object && object.status !== "present")
      error("state.issue.heldButGone", {
        object: object.name,
        status: object.status,
        name: names[0] ?? "",
      });
  }

  for (const object of facts.objects) {
    link("object", object.id, "location", object.location);
    notFuture("object", object.id, object.introducedIn);
  }
  const parents = new Map(facts.locations.map((l) => [l.id, l.parent]));
  for (const location of facts.locations) {
    link("location", location.id, "location", location.parent);
    const seen = new Set<string>([location.id]);
    for (
      let next = location.parent;
      next !== null && next !== undefined;
      next = parents.get(next) ?? null
    ) {
      if (seen.has(next)) {
        error("state.issue.locationCycle", { id: location.id });
        break;
      }
      seen.add(next);
    }
  }
  for (const thread of threads) {
    notFuture("thread", thread.id, thread.lastAdvancedIn);
    if (thread.lastAdvancedIn < thread.introducedIn)
      error("state.issue.threadOrder", { title: thread.title });
  }
  for (const event of timeline) {
    for (const participant of event.participants) link("event", event.id, "character", participant);
    link("event", event.id, "location", event.location);
    notFuture("event", event.id, event.chapter);
  }

  for (const [customType, records] of Object.entries(facts.custom)) {
    const config = customTypes[customType];
    if (!config) {
      warn("state.issue.unknownCustomType", { customType });
      continue;
    }
    for (const record of records) {
      for (const [field, value] of Object.entries(record.fields)) {
        const type = config.fields[field];
        if (type === undefined) warn("state.issue.unknownField", { customType, field });
        else if (
          coerceField(Array.isArray(value) ? JSON.stringify(value) : String(value), type) ===
          undefined
        )
          warn("state.issue.badFieldValue", { field, expected: type, value: String(value) });
      }
    }
  }
  return issues;
}
