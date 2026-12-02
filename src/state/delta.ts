/**
 * A state delta: what one chapter changed. The observer agent writes only these
 * operations, never whole state files. Code validates them and applies them (see apply.ts).
 *
 * The operation schema is sent to the model, so it stays strict-compatible: every object
 * closed, every field required, "no value" written as null, and unions as anyOf (z.union).
 */
import { z } from "zod";
import {
  characterStatusSchema,
  objectStatusSchema,
  threadStatusSchema,
  stateTextSchema,
} from "./schema.ts";

const evidence = z.string().describe("A short quote from the chapter that shows this change.");
const id = z.string().describe("A short stable id, e.g. a name in lowercase with dashes.");
const ref = z.string().nullable();
const fieldList = z
  .array(z.strictObject({ key: z.string(), value: z.string() }))
  .describe("Values are text; numbers, true/false and lists (a, b) are converted.");

const add = z.literal("add");
const update = z.literal("update");

export const addCharacterOp = z.strictObject({
  op: add,
  type: z.literal("character"),
  id,
  name: z.string(),
  aliases: z.array(z.string()),
  status: characterStatusSchema,
  location: ref,
  emotion: stateTextSchema.nullable(),
  evidence,
});

/** null or [] means "no change". */
export const updateCharacterOp = z.strictObject({
  op: update,
  type: z.literal("character"),
  id,
  name: z.string().nullable(),
  addAliases: z.array(z.string()),
  status: characterStatusSchema.nullable(),
  location: ref,
  emotion: stateTextSchema.nullable(),
  learns: z.array(z.strictObject({ fact: stateTextSchema, source: z.string().nullable() })),
  gains: z.array(z.string()).describe("Object ids the character now carries."),
  loses: z.array(z.string()).describe("Object ids the character no longer carries."),
  relationships: z.array(
    z.strictObject({ with: z.string(), kind: stateTextSchema, note: z.string().nullable() }),
  ),
  evidence,
});

export const addObjectOp = z.strictObject({
  op: add,
  type: z.literal("object"),
  id,
  name: z.string(),
  status: objectStatusSchema,
  location: ref,
  holder: ref.describe("The id of the character who carries it, if any."),
  note: z.string().nullable(),
  evidence,
});

export const updateObjectOp = z.strictObject({
  op: update,
  type: z.literal("object"),
  id,
  name: z.string().nullable(),
  status: objectStatusSchema.nullable(),
  location: ref,
  note: z.string().nullable(),
  evidence,
});

export const addLocationOp = z.strictObject({
  op: add,
  type: z.literal("location"),
  id,
  name: z.string(),
  description: z.string().nullable(),
  parent: ref,
  evidence,
});

export const updateLocationOp = z.strictObject({
  op: update,
  type: z.literal("location"),
  id,
  name: z.string().nullable(),
  description: z.string().nullable(),
  parent: ref,
  evidence,
});

export const addThreadOp = z.strictObject({
  op: add,
  type: z.literal("thread"),
  id,
  title: z.string(),
  payoff: z.string().nullable(),
  evidence,
});

export const updateThreadOp = z.strictObject({
  op: update,
  type: z.literal("thread"),
  id,
  status: threadStatusSchema.nullable(),
  title: z.string().nullable(),
  payoff: z.string().nullable(),
  note: z.string().nullable(),
  evidence,
});

export const addEventOp = z.strictObject({
  op: add,
  type: z.literal("event"),
  id,
  when: z.string().nullable(),
  summary: stateTextSchema,
  participants: z.array(z.string()),
  location: ref,
  evidence,
});

export const addRuleOp = z.strictObject({
  op: add,
  type: z.literal("rule"),
  id,
  rule: stateTextSchema,
  evidence,
});

export const addNoteOp = z.strictObject({
  op: add,
  type: z.literal("note"),
  id,
  text: stateTextSchema,
  subjects: z.array(z.string()),
  evidence,
});

export const addCustomOp = z.strictObject({
  op: add,
  type: z.literal("custom"),
  customType: z.string(),
  id,
  name: z.string().nullable(),
  fields: fieldList,
  evidence,
});

export const updateCustomOp = z.strictObject({
  op: update,
  type: z.literal("custom"),
  customType: z.string(),
  id,
  name: z.string().nullable(),
  fields: fieldList,
  evidence,
});

export const entityTypeSchema = z.enum([
  "character",
  "object",
  "location",
  "thread",
  "event",
  "rule",
  "note",
  "custom",
]);

export const removeOp = z.strictObject({
  op: z.literal("remove"),
  type: entityTypeSchema,
  customType: z.string().nullable(),
  id,
  evidence,
});

export const deltaOperationSchema = z.union([
  addCharacterOp,
  updateCharacterOp,
  addObjectOp,
  updateObjectOp,
  addLocationOp,
  updateLocationOp,
  addThreadOp,
  updateThreadOp,
  addEventOp,
  addRuleOp,
  addNoteOp,
  addCustomOp,
  updateCustomOp,
  removeOp,
]);

/** What the observer agent returns. */
export const observerOutputSchema = z.strictObject({ operations: z.array(deltaOperationSchema) });

/** A delta as stored in `runs/<n>/delta.json`: the operations plus the chapter they belong to. */
export const stateDeltaSchema = z.strictObject({
  version: z.literal(1),
  chapter: z.int().min(0),
  operations: z.array(deltaOperationSchema),
});

export type EntityType = z.output<typeof entityTypeSchema>;
export type DeltaOperation = z.output<typeof deltaOperationSchema>;
export type StateDelta = z.output<typeof stateDeltaSchema>;
