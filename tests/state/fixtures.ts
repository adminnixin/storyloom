/**
 * A small multilingual cast: names, ids and facts in English, Simplified Chinese, Japanese,
 * Spanish and Arabic, so every state test also checks that no script is treated specially.
 */
import { applyDelta, type ApplyOptions } from "../../src/state/apply.ts";
import type { DeltaOperation, StateDelta } from "../../src/state/delta.ts";
import { emptyState, type StoryState } from "../../src/state/schema.ts";

export const options: ApplyOptions = {
  language: "en",
  customTypes: {
    spell: {
      description: null,
      fields: { cost: "number", school: "text", known: "boolean", tags: "list" },
    },
  },
};

const blankUpdate = {
  name: null,
  addAliases: [],
  status: null,
  location: null,
  emotion: null,
  learns: [],
  gains: [],
  loses: [],
  relationships: [],
};

/** An "update character" operation where only the given fields change. */
export function updateCharacter(
  id: string,
  change: Partial<
    Omit<Extract<DeltaOperation, { op: "update"; type: "character" }>, "op" | "type" | "id">
  >,
): DeltaOperation {
  return { op: "update", type: "character", id, ...blankUpdate, evidence: "…", ...change };
}

export function delta(chapter: number, operations: DeltaOperation[]): StateDelta {
  return { version: 1, chapter, operations };
}

export const setupOperations: DeltaOperation[] = [
  {
    op: "add",
    type: "location",
    id: "harbor",
    name: "Harbor",
    description: "Fog every morning.",
    parent: null,
    evidence: "the harbor in fog",
  },
  {
    op: "add",
    type: "location",
    id: "大观园",
    name: "大观园",
    description: null,
    parent: null,
    evidence: "进了大观园",
  },
  {
    op: "add",
    type: "location",
    id: "lighthouse",
    name: "Lighthouse",
    description: null,
    parent: "harbor",
    evidence: "the lighthouse above the harbor",
  },
  {
    op: "add",
    type: "character",
    id: "mira",
    name: "Mira",
    aliases: ["the keeper's daughter"],
    status: "alive",
    location: "harbor",
    emotion: "restless",
    evidence: "Mira watched the boats.",
  },
  {
    op: "add",
    type: "character",
    id: "林黛玉",
    name: "林黛玉",
    aliases: ["颦儿"],
    status: "alive",
    location: "大观园",
    emotion: null,
    evidence: "黛玉葬花",
  },
  {
    op: "add",
    type: "character",
    id: "さくら",
    name: "さくら",
    aliases: [],
    status: "alive",
    location: null,
    emotion: null,
    evidence: "さくらは笑った。",
  },
  // "José" written with a combining accent; the state must store it in NFC form.
  {
    op: "add",
    type: "character",
    id: "jose",
    name: "Jose\u0301",
    aliases: [],
    status: "alive",
    location: "harbor",
    emotion: null,
    evidence: "José llegó al puerto.",
  },
  {
    op: "add",
    type: "character",
    id: "محمد",
    name: "محمد",
    aliases: [],
    status: "alive",
    location: null,
    emotion: null,
    evidence: "وصل محمد إلى الميناء.",
  },
  {
    op: "add",
    type: "object",
    id: "brass-key",
    name: "brass key",
    status: "present",
    location: null,
    holder: "mira",
    note: null,
    evidence: "the brass key in her pocket",
  },
  {
    op: "add",
    type: "object",
    id: "حقيبة",
    name: "حقيبة جلدية",
    status: "present",
    location: "harbor",
    holder: null,
    note: null,
    evidence: "حقيبة جلدية على الرصيف",
  },
  {
    op: "add",
    type: "thread",
    id: "letter",
    title: "Who wrote the letter?",
    payoff: "The keeper wrote it.",
    evidence: "an unsigned letter",
  },
  {
    op: "add",
    type: "rule",
    id: "fog",
    rule: "Ships never sail in the fog.",
    evidence: "No ship sails in fog.",
  },
];

/** The initial state (chapter 0) built from the setup operations. */
export function setupState(): StoryState {
  const result = applyDelta(emptyState(), delta(0, setupOperations), options);
  if (!result.ok) throw new Error(`setup failed: ${JSON.stringify(result.issues)}`);
  return result.state;
}
