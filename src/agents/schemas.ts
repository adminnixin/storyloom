/**
 * JSON outputs that agents can produce, by name: an agent with `output: json:ChapterIntent`
 * must return a value matching `chapterIntentSchema`. Every schema here is sent to models,
 * so it stays strict-compatible (closed objects, all fields required, null for "none").
 */
import { z } from "zod";
import { deltaOperationSchema, observerOutputSchema } from "../state/delta.ts";

const list = (description: string) => z.array(z.string()).describe(description);

/** The planner's plan for one chapter. */
export const chapterIntentSchema = z.strictObject({
  title: z.string().nullable(),
  summary: z.string().describe("What happens in this chapter, in a few sentences."),
  goals: list("What the chapter must achieve for the story."),
  beats: list("The scenes or story beats, in order."),
  mustInclude: list("Things that must appear."),
  mustAvoid: list("Things that must not happen or appear."),
  characters: list("Ids of the characters who appear."),
  threads: list("Ids of the threads this chapter advances."),
});

export const auditSeveritySchema = z.enum(["blocking", "major", "minor"]);

export const auditIssueSchema = z.strictObject({
  dimension: z.string(),
  severity: auditSeveritySchema,
  evidence: z.string().describe("A short exact quote from the draft."),
  location: z.string().nullable(),
  suggestion: z.string(),
});

/** The auditor's findings. Code checks (length, …) add issues in the same shape. */
export const auditReportSchema = z.strictObject({
  issues: z.array(auditIssueSchema),
  summary: z.string().nullable(),
});

/** The architect's bible and starting state, built from the author's brief. */
export const architectOutputSchema = z.strictObject({
  premise: z.string(),
  style: z.string(),
  rules: z.string(),
  outline: z.string(),
  focus: z.string(),
  characters: z.array(
    z.strictObject({
      id: z.string(),
      name: z.string(),
      aliases: z.array(z.string()),
      card: z.string().describe("The character card, in Markdown."),
    }),
  ),
  world: z.array(z.strictObject({ id: z.string(), name: z.string(), text: z.string() })),
  operations: z.array(deltaOperationSchema).describe("The story state at the start (chapter 0)."),
});

/** The summarizer's summary of one finished chapter. */
export const chapterSummarySchema = z.strictObject({
  summary: z.string().describe("What happens in the chapter, in a short paragraph."),
});

/** The arc summarizer's summary of the last arc, and the refreshed summary of the book. */
export const arcSummarySchema = z.strictObject({
  title: z.string().nullable(),
  summary: z.string().describe("What happens in the arc, in one or two paragraphs."),
  book: z.string().describe("What has happened in the whole book so far."),
});

export const OUTPUT_SCHEMAS = {
  ChapterIntent: chapterIntentSchema,
  AuditReport: auditReportSchema,
  ObserverOutput: observerOutputSchema,
  ArchitectOutput: architectOutputSchema,
  ChapterSummary: chapterSummarySchema,
  ArcSummary: arcSummarySchema,
} as const;

export type OutputSchemaName = keyof typeof OUTPUT_SCHEMAS;
export type ChapterIntent = z.output<typeof chapterIntentSchema>;
export type AuditIssue = z.output<typeof auditIssueSchema>;
export type AuditSeverity = z.output<typeof auditSeveritySchema>;
export type AuditReport = z.output<typeof auditReportSchema>;
export type ArchitectOutput = z.output<typeof architectOutputSchema>;
export type ChapterSummary = z.output<typeof chapterSummarySchema>;
export type ArcSummary = z.output<typeof arcSummarySchema>;

export function isOutputSchemaName(name: string): name is OutputSchemaName {
  return Object.hasOwn(OUTPUT_SCHEMAS, name);
}
