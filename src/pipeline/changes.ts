/** Describes a delta in plain words (UI language) for the human gate. */
import { t } from "../i18n/index.ts";
import type { DeltaOperation, StateDelta } from "../state/delta.ts";
import type { StoryState } from "../state/schema.ts";

export function describeDelta(delta: StateDelta, state: StoryState): string[] {
  const lines: string[] = [];
  // Names introduced earlier in the same delta count too.
  const names = new Map<string, string>();
  for (const c of state.characters) names.set(c.id, c.name);
  for (const o of state.facts.objects) names.set(o.id, o.name);
  for (const l of state.facts.locations) names.set(l.id, l.name);
  for (const th of state.threads) names.set(th.id, th.title);
  const nameOf = (id: string) => names.get(id) ?? id;
  const type = (value: string) => t(`state.type.${value}`);
  const status = (value: string) => t(`state.status.${value}`);

  for (const op of delta.operations) {
    if (op.op === "add") {
      const label = addedName(op);
      names.set(op.id, label);
      lines.push(t("gate.change.add", { type: type(op.type), name: label }));
      continue;
    }
    if (op.op === "remove") {
      lines.push(t("gate.change.remove", { type: type(op.type), name: nameOf(op.id) }));
      continue;
    }
    const name = nameOf(op.id);
    switch (op.type) {
      case "character":
        if (op.status !== null)
          lines.push(t("gate.change.status", { name, status: status(op.status) }));
        if (op.location !== null)
          lines.push(t("gate.change.moves", { name, location: nameOf(op.location) }));
        if (op.emotion !== null) lines.push(t("gate.change.mood", { name, mood: op.emotion }));
        for (const { fact } of op.learns) lines.push(t("gate.change.learns", { name, fact }));
        for (const object of op.gains)
          lines.push(t("gate.change.gains", { name, object: nameOf(object) }));
        for (const object of op.loses)
          lines.push(t("gate.change.loses", { name, object: nameOf(object) }));
        for (const relation of op.relationships)
          lines.push(
            t("gate.change.relationship", {
              name,
              other: nameOf(relation.with),
              kind: relation.kind,
            }),
          );
        if (op.name !== null || op.addAliases.length > 0)
          lines.push(t("gate.change.update", { type: type("character"), name }));
        break;
      case "object":
        if (op.status !== null)
          lines.push(t("gate.change.status", { name, status: status(op.status) }));
        if (op.location !== null)
          lines.push(t("gate.change.moves", { name, location: nameOf(op.location) }));
        if (op.name !== null || op.note !== null)
          lines.push(t("gate.change.update", { type: type("object"), name }));
        break;
      case "thread":
        if (op.status !== null)
          lines.push(t("gate.change.status", { name, status: status(op.status) }));
        if (op.note !== null) lines.push(t("gate.change.threadNote", { name, note: op.note }));
        if (op.title !== null || op.payoff !== null)
          lines.push(t("gate.change.update", { type: type("thread"), name }));
        break;
      default:
        lines.push(t("gate.change.update", { type: type(op.type), name }));
    }
  }
  return lines;
}

function addedName(op: Extract<DeltaOperation, { op: "add" }>): string {
  switch (op.type) {
    case "thread":
      return op.title;
    case "event":
      return op.summary;
    case "rule":
      return op.rule;
    case "note":
      return op.text;
    case "custom":
      return op.name ?? op.id;
    default:
      return op.name;
  }
}
