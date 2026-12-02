/**
 * Read-only Markdown views of the state (`state/*.md`), regenerated on every save.
 * Labels are in the UI language; names are sorted with the book's language.
 * Edits to these files are never read back.
 */
import { t } from "../i18n/index.ts";
import { holderOf } from "./apply.ts";
import type { StoryState, Thread, ThreadStatus } from "./schema.ts";

export const PROJECTION_FILES = {
  characters: "characters.md",
  threads: "threads.md",
  timeline: "timeline.md",
  facts: "facts.md",
  summaries: "summaries.md",
} as const;

export type ProjectionPart = keyof typeof PROJECTION_FILES;

const THREAD_ORDER: readonly ThreadStatus[] = ["open", "progressing", "resolved", "abandoned"];

export function renderProjections(state: StoryState, language: string): Record<string, string> {
  return {
    [PROJECTION_FILES.characters]: renderCharacters(state, language),
    [PROJECTION_FILES.threads]: renderThreads(state),
    [PROJECTION_FILES.timeline]: renderTimeline(state),
    [PROJECTION_FILES.facts]: renderFacts(state, language),
    [PROJECTION_FILES.summaries]: renderSummaries(state),
  };
}

export function renderProjection(
  state: StoryState,
  part: ProjectionPart,
  language: string,
): string {
  return renderProjections(state, language)[PROJECTION_FILES[part]] ?? "";
}

function header(state: StoryState, source: string, titleKey: string): string[] {
  return [
    `<!-- ${t("state.projection.notice", { file: source, chapter: state.lastChapter })} -->`,
    "",
    `# ${t(titleKey)}`,
    "",
  ];
}

const ch = (chapter: number): string => t("state.projection.chapter", { chapter });
const empty = (): string => `_${t("state.projection.empty")}_`;
const finish = (lines: string[]): string => `${lines.join("\n").replace(/\n{3,}/gu, "\n\n")}\n`;

function renderCharacters(state: StoryState, language: string): string {
  const lines = header(state, "characters.json", "state.projection.characters");
  const collator = new Intl.Collator(language);
  const nameOf = (id: string) => state.characters.find((c) => c.id === id)?.name ?? id;
  const objectName = (id: string) => state.facts.objects.find((o) => o.id === id)?.name ?? id;
  const placeName = (id: string) => state.facts.locations.find((l) => l.id === id)?.name ?? id;

  const characters = [...state.characters].sort((a, b) => collator.compare(a.name, b.name));
  if (characters.length === 0) lines.push(empty());
  for (const c of characters) {
    lines.push(`## ${c.name} (\`${c.id}\`)`, "");
    lines.push(
      `- ${t("state.label.status")}: ${t(`state.status.${c.status}`)} (${ch(c.statusSince)})`,
    );
    if (c.aliases.length > 0) lines.push(`- ${t("state.label.aliases")}: ${c.aliases.join(", ")}`);
    if (c.location) lines.push(`- ${t("state.label.location")}: ${placeName(c.location)}`);
    if (c.emotion)
      lines.push(`- ${t("state.label.emotion")}: ${c.emotion.state} (${ch(c.emotion.since)})`);
    if (c.inventory.length > 0)
      lines.push(
        `- ${t("state.label.inventory")}: ${c.inventory.map((i) => `${objectName(i.object)} (${ch(i.since)})`).join(", ")}`,
      );
    if (c.relationships.length > 0) {
      lines.push(`- ${t("state.label.relationships")}:`);
      for (const r of c.relationships)
        lines.push(
          `  - ${nameOf(r.with)}: ${r.kind}${r.note ? ` — ${r.note}` : ""} (${ch(r.since)})`,
        );
    }
    if (c.knowledge.length > 0) {
      lines.push(`- ${t("state.label.knowledge")}:`);
      for (const k of c.knowledge)
        lines.push(`  - ${k.fact} (${ch(k.since)}${k.source ? `; ${k.source}` : ""})`);
    }
    lines.push(`- ${t("state.label.seen", { first: c.introducedIn, last: c.lastSeenIn })}`, "");
  }
  return finish(lines);
}

function renderThreads(state: StoryState): string {
  const lines = header(state, "threads.json", "state.projection.threads");
  if (state.threads.length === 0) lines.push(empty());
  for (const status of THREAD_ORDER) {
    const threads = state.threads.filter((thread) => thread.status === status);
    if (threads.length === 0) continue;
    lines.push(`## ${t(`state.status.${status}`)}`, "");
    for (const thread of threads) lines.push(...threadLines(thread));
    lines.push("");
  }
  return finish(lines);
}

export function threadLines(thread: Thread): string[] {
  const lines = [
    `- **${thread.title}** (\`${thread.id}\`) — ${t("state.label.threadSpan", { introduced: thread.introducedIn, advanced: thread.lastAdvancedIn })}`,
  ];
  if (thread.payoff) lines.push(`  - ${t("state.label.payoff")}: ${thread.payoff}`);
  for (const note of thread.notes) lines.push(`  - ${ch(note.chapter)}: ${note.text}`);
  return lines;
}

function renderTimeline(state: StoryState): string {
  const lines = header(state, "timeline.json", "state.projection.timeline");
  const nameOf = (id: string) => state.characters.find((c) => c.id === id)?.name ?? id;
  const placeName = (id: string) => state.facts.locations.find((l) => l.id === id)?.name ?? id;
  if (state.timeline.length === 0) lines.push(empty());

  const chapters = [...new Set(state.timeline.map((event) => event.chapter))].sort((a, b) => a - b);
  for (const chapter of chapters) {
    lines.push(`## ${ch(chapter)}`, "");
    for (const event of state.timeline.filter((e) => e.chapter === chapter)) {
      const when = event.when ? `${event.when}: ` : "";
      const who =
        event.participants.length > 0 ? ` — ${event.participants.map(nameOf).join(", ")}` : "";
      const where = event.location ? ` (${placeName(event.location)})` : "";
      lines.push(`- ${when}${event.summary}${who}${where}`);
    }
    lines.push("");
  }
  return finish(lines);
}

function renderFacts(state: StoryState, language: string): string {
  const lines = header(state, "facts.json", "state.projection.facts");
  const collator = new Intl.Collator(language);
  const byName = <T extends { name: string }>(list: readonly T[]) =>
    [...list].sort((a, b) => collator.compare(a.name, b.name));
  const placeName = (id: string) => state.facts.locations.find((l) => l.id === id)?.name ?? id;
  const { objects, locations, rules, notes, custom } = state.facts;

  lines.push(`## ${t("state.projection.objects")}`, "");
  if (objects.length === 0) lines.push(empty());
  for (const object of byName(objects)) {
    const holder = holderOf(state, object.id);
    const parts = [t(`state.status.${object.status}`)];
    if (holder) parts.push(t("state.label.heldBy", { name: holder.name }));
    if (object.location) parts.push(placeName(object.location));
    lines.push(
      `- **${object.name}** (\`${object.id}\`): ${parts.join(", ")}${object.note ? ` — ${object.note}` : ""}`,
    );
  }

  lines.push("", `## ${t("state.projection.locations")}`, "");
  if (locations.length === 0) lines.push(empty());
  for (const location of byName(locations)) {
    const parent = location.parent ? ` ⊂ ${placeName(location.parent)}` : "";
    lines.push(
      `- **${location.name}** (\`${location.id}\`)${parent}${location.description ? `: ${location.description}` : ""}`,
    );
  }

  lines.push("", `## ${t("state.projection.rules")}`, "");
  if (rules.length === 0) lines.push(empty());
  for (const rule of rules) lines.push(`- ${rule.rule} (${ch(rule.since)})`);

  lines.push("", `## ${t("state.projection.notes")}`, "");
  if (notes.length === 0) lines.push(empty());
  for (const note of notes) lines.push(`- ${note.text} (${ch(note.since)})`);

  for (const [type, records] of Object.entries(custom)) {
    lines.push("", `## ${type}`, "");
    if (records.length === 0) lines.push(empty());
    for (const record of records) {
      const fields = Object.entries(record.fields)
        .map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(", ") : String(value)}`)
        .join("; ");
      lines.push(
        `- **${record.name ?? record.id}** (\`${record.id}\`)${fields ? `: ${fields}` : ""}`,
      );
    }
  }
  return finish(lines);
}

function renderSummaries(state: StoryState): string {
  const lines = header(state, "summaries.json", "state.projection.summaries");
  const { book, arcs, chapters } = state.summaries;
  if (!book && arcs.length === 0 && chapters.length === 0) lines.push(empty());
  if (book) lines.push(`## ${t("state.projection.book")}`, "", book, "");
  if (arcs.length > 0) {
    lines.push(`## ${t("state.projection.arcs")}`, "");
    for (const arc of arcs)
      lines.push(`### ${arc.title ?? arc.id} (${ch(arc.from)}–${ch(arc.to)})`, "", arc.summary, "");
  }
  if (chapters.length > 0) {
    lines.push(`## ${t("state.projection.chapters")}`, "");
    for (const summary of [...chapters].sort((a, b) => a.chapter - b.chapter))
      lines.push(`### ${ch(summary.chapter)}`, "", summary.summary, "");
  }
  return finish(lines);
}
