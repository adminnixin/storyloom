import { describe, expect, it } from "vitest";
import { toJsonSchema, strictProblems } from "../../src/llm/structured.ts";
import { applyDelta, holderOf } from "../../src/state/apply.ts";
import { observerOutputSchema, type DeltaOperation } from "../../src/state/delta.ts";
import type { StateIssue } from "../../src/state/issues.ts";
import { delta, options, setupState, updateCharacter } from "./fixtures.ts";

const keys = (issues: StateIssue[], severity: "error" | "warning" = "error") =>
  issues.filter((issue) => issue.severity === severity).map((issue) => issue.messageKey);

it("checks evidence against NFC/whitespace-normalized prose and rejects empty or invented quotes", () => {
  const before = setupState();
  for (const evidence of ["José\n watches", "made up", " "]) {
    const result = applyDelta(
      before,
      delta(1, [updateCharacter("jose", { emotion: "quiet", evidence })]),
      {
        ...options,
        evidenceText: "Jose\u0301  watches the sea.",
      },
    );
    expect(result.ok).toBe(evidence.startsWith("José"));
    if (!result.ok) {
      expect(keys(result.issues)).toContain("state.issue.evidenceNotFound");
      expect(result.state).toBe(before);
    }
  }
});

function apply(chapter: number, operations: DeltaOperation[], state = setupState()) {
  return applyDelta(state, delta(chapter, operations), options);
}

describe("the setup delta", () => {
  it("builds the initial state in every script, stored as NFC", () => {
    const state = setupState();
    expect(state.characters.map((c) => c.id)).toEqual(["mira", "林黛玉", "さくら", "jose", "محمد"]);
    expect(state.characters.find((c) => c.id === "jose")?.name).toBe("José");
    expect(state.characters.find((c) => c.id === "jose")?.name).toHaveLength(4);
    expect(state.facts.locations.find((l) => l.id === "lighthouse")?.parent).toBe("harbor");
    expect(holderOf(state, "brass-key")?.id).toBe("mira");
    expect(state.threads[0]).toMatchObject({
      id: "letter",
      status: "open",
      introducedIn: 0,
      lastAdvancedIn: 0,
    });
    expect(state.lastChapter).toBe(0);
  });
});

describe("applyDelta", () => {
  it("returns a new state and never changes the input", () => {
    const before = setupState();
    const frozen = structuredClone(before);
    const result = apply(
      1,
      [updateCharacter("mira", { location: "lighthouse", emotion: "afraid" })],
      before,
    );

    expect(result.ok).toBe(true);
    expect(before).toEqual(frozen);
    expect(result.state.characters[0]).toMatchObject({
      location: "lighthouse",
      emotion: { state: "afraid", since: 1 },
      lastSeenIn: 1,
    });
    expect(result.state.lastChapter).toBe(1);
  });

  it("applies nothing when any operation has an error", () => {
    const before = setupState();
    const result = apply(
      1,
      [
        updateCharacter("mira", { location: "lighthouse" }),
        updateCharacter("nobody", { emotion: "sad" }),
      ],
      before,
    );
    expect(result.ok).toBe(false);
    expect(result.state).toBe(before);
    expect(keys(result.issues)).toEqual(["state.issue.unknownId"]);
    expect(result.issues[0]?.op).toBe(1);
  });

  it("only accepts the next chapter", () => {
    expect(keys(apply(2, []).issues)).toEqual(["state.issue.chapterOrder"]);
    expect(apply(1, []).ok).toBe(true);
  });

  it("stops a dead character from acting", () => {
    const died = apply(1, [updateCharacter("mira", { status: "dead" })]);
    expect(died.ok).toBe(true);
    expect(died.state.characters[0]).toMatchObject({ status: "dead", statusSince: 1 });

    const moves = apply(2, [updateCharacter("mira", { location: "harbor" })], died.state);
    expect(moves.issues).toEqual([
      expect.objectContaining({
        messageKey: "state.issue.deadCharacterActs",
        vars: { name: "Mira", chapter: 1 },
      }),
    ]);

    const event: DeltaOperation = {
      op: "add",
      type: "event",
      id: "funeral",
      when: null,
      summary: "Mira speaks at her own funeral.",
      participants: ["mira"],
      location: null,
      evidence: "…",
    };
    expect(keys(apply(2, [event], died.state).issues)).toEqual(["state.issue.deadCharacterActs"]);
    expect(
      apply(2, [updateCharacter("mira", { status: "alive", location: "harbor" })], died.state).ok,
    ).toBe(true);
  });

  it("lets a character act earlier in the chapter in which they die", () => {
    const result = apply(1, [
      updateCharacter("mira", { status: "dead" }),
      {
        op: "add",
        type: "event",
        id: "storm",
        when: "that night",
        summary: "The storm took the lighthouse.",
        participants: ["mira", "jose"],
        location: "lighthouse",
        evidence: "…",
      },
    ]);
    expect(result.ok).toBe(true);
  });

  it("does not let anyone pick up a lost object until it is found", () => {
    const lost = apply(1, [
      {
        op: "update",
        type: "object",
        id: "brass-key",
        name: null,
        status: "lost",
        location: null,
        note: null,
        evidence: "the key slipped into the sea",
      },
    ]);
    expect(holderOf(lost.state, "brass-key")).toBeUndefined();

    const taken = apply(2, [updateCharacter("jose", { gains: ["brass-key"] })], lost.state);
    expect(taken.issues).toEqual([
      expect.objectContaining({
        messageKey: "state.issue.objectUnavailable",
        vars: { object: "brass key", status: "lost" },
      }),
    ]);

    const found = apply(
      2,
      [
        {
          op: "update",
          type: "object",
          id: "brass-key",
          name: null,
          status: "present",
          location: "harbor",
          note: null,
          evidence: "the tide returned it",
        },
        updateCharacter("jose", { gains: ["brass-key"] }),
      ],
      lost.state,
    );
    expect(found.ok).toBe(true);
    expect(holderOf(found.state, "brass-key")?.id).toBe("jose");
  });

  it("moves an object between characters and refuses to drop what is not carried", () => {
    const given = apply(1, [updateCharacter("محمد", { gains: ["brass-key"] })]);
    expect(given.ok).toBe(true);
    expect(holderOf(given.state, "brass-key")?.id).toBe("محمد");
    expect(given.state.characters[0]?.inventory).toEqual([]);

    expect(keys(apply(1, [updateCharacter("さくら", { loses: ["brass-key"] })]).issues)).toEqual([
      "state.issue.notHolding",
    ]);
  });

  it("finds characters by id in any case, by name or by alias, and says so", () => {
    const result = apply(1, [
      updateCharacter("MIRA", { emotion: "calm" }),
      updateCharacter("颦儿", { learns: [{ fact: "宝玉在等她", source: "紫鹃" }] }),
      updateCharacter("José", { relationships: [{ with: "Mira", kind: "friend", note: null }] }),
    ]);
    expect(result.ok).toBe(true);
    expect(keys(result.issues, "warning")).toEqual([
      "state.issue.idNormalized",
      "state.issue.idNormalized",
      "state.issue.idNormalized",
      "state.issue.idNormalized",
    ]);
    expect(result.state.characters.find((c) => c.id === "林黛玉")?.knowledge).toEqual([
      { fact: "宝玉在等她", since: 1, source: "紫鹃" },
    ]);
    expect(result.state.characters.find((c) => c.id === "jose")?.relationships).toEqual([
      { with: "mira", kind: "friend", note: null, since: 1 },
    ]);
  });

  it("checks ids of new things", () => {
    const add = (id: string): DeltaOperation => ({
      op: "add",
      type: "rule",
      id,
      rule: "x",
      evidence: "…",
    });
    expect(keys(apply(1, [add("fog")]).issues)).toEqual(["state.issue.duplicateId"]);
    expect(keys(apply(1, [add("!!!")]).issues)).toEqual(["state.issue.invalidId"]);
    const spaced = apply(1, [add("tide rule")]);
    expect(spaced.ok).toBe(true);
    expect(spaced.state.facts.rules.at(-1)?.id).toBe("tide-rule");
    expect(keys(spaced.issues, "warning")).toEqual(["state.issue.idNormalized"]);
  });

  it("warns about repeated knowledge, missing evidence and unknown note subjects", () => {
    const learned = apply(1, [
      updateCharacter("mira", { learns: [{ fact: "The keeper wrote the letter.", source: null }] }),
    ]);
    const again = apply(
      2,
      [
        {
          ...updateCharacter("mira", {
            learns: [{ fact: "the keeper wrote the letter.", source: null }],
          }),
          evidence: "",
        },
        {
          op: "add",
          type: "note",
          id: "n1",
          text: "Gulls follow the boat.",
          subjects: ["mira", "gulls"],
          evidence: "…",
        },
      ],
      learned.state,
    );
    expect(again.ok).toBe(true);
    expect(keys(again.issues, "warning")).toEqual([
      "state.issue.missingEvidence",
      "state.issue.duplicateKnowledge",
      "state.issue.unknownSubject",
    ]);
    expect(again.state.characters[0]?.knowledge).toHaveLength(1);
  });

  it("tracks threads and refuses to advance a closed one", () => {
    const thread = (
      status: "open" | "progressing" | "resolved" | null,
      note: string | null,
    ): DeltaOperation => ({
      op: "update",
      type: "thread",
      id: "letter",
      status,
      title: null,
      payoff: null,
      note,
      evidence: "…",
    });
    const progressing = apply(1, [thread("progressing", "Mira finds the ink.")]);
    expect(progressing.state.threads[0]).toMatchObject({
      status: "progressing",
      lastAdvancedIn: 1,
      notes: [{ chapter: 1, text: "Mira finds the ink." }],
    });

    const resolved = apply(2, [thread("resolved", null)], progressing.state);
    expect(keys(apply(3, [thread(null, "more")], resolved.state).issues)).toEqual([
      "state.issue.threadClosed",
    ]);
    const reopened = apply(3, [thread("open", "A second letter.")], resolved.state);
    expect(reopened.ok).toBe(true);
    expect(keys(reopened.issues, "warning")).toEqual(["state.issue.threadReopened"]);
  });

  it("refuses a location inside itself", () => {
    const result = apply(1, [
      {
        op: "update",
        type: "location",
        id: "harbor",
        name: null,
        description: null,
        parent: "lighthouse",
        evidence: "…",
      },
    ]);
    expect(keys(result.issues)).toEqual(["state.issue.locationCycle"]);
  });

  it("removes things only when nothing points at them", () => {
    const remove = (type: "character" | "location" | "object", id: string): DeltaOperation => ({
      op: "remove",
      type,
      customType: null,
      id,
      evidence: "retcon",
    });
    expect(keys(apply(1, [remove("location", "harbor")]).issues)).toEqual([
      "state.issue.stillReferenced",
    ]);

    const noKey = apply(1, [remove("object", "brass-key")]);
    expect(noKey.ok).toBe(true);
    expect(noKey.state.characters[0]?.inventory).toEqual([]);
    expect(apply(1, [remove("character", "さくら")]).state.characters).toHaveLength(4);
  });

  it("stores custom types with typed fields", () => {
    const fields = (pairs: Record<string, string>) =>
      Object.entries(pairs).map(([key, value]) => ({ key, value }));
    const add = (
      id: string,
      pairs: Record<string, string>,
      customType = "spell",
    ): DeltaOperation => ({
      op: "add",
      type: "custom",
      customType,
      id,
      name: "Fog Call",
      fields: fields(pairs),
      evidence: "…",
    });

    const ok = apply(1, [
      add("fog-call", { cost: "3", school: "weather", known: "TRUE", tags: "sea、风, fog" }),
    ]);
    expect(ok.ok).toBe(true);
    expect(ok.state.facts.custom.spell?.[0]?.fields).toEqual({
      cost: 3,
      school: "weather",
      known: true,
      tags: ["sea", "风", "fog"],
    });

    expect(keys(apply(1, [add("x", { cost: "three" })]).issues)).toEqual([
      "state.issue.badFieldValue",
    ]);
    expect(keys(apply(1, [add("x", { color: "red" })]).issues)).toEqual([
      "state.issue.unknownField",
    ]);
    expect(keys(apply(1, [add("x", {}, "potion")]).issues)).toEqual([
      "state.issue.unknownCustomType",
    ]);
  });
});

describe("the observer's output schema", () => {
  it("is accepted by strict JSON schema mode", () => {
    const schema = toJsonSchema(observerOutputSchema);
    expect(strictProblems(schema)).toEqual([]);
    expect(JSON.stringify(schema)).not.toContain('"oneOf"');
  });
});
