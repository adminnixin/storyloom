/**
 * Settings of the code checks, from the `checks:` part of `audits/*.yaml`. Every field has a
 * default here, so a project without the file (or with only some fields) still works.
 */
import { z } from "zod";
import { auditSeveritySchema } from "../agents/schemas.ts";

const share = z.number().min(0).max(1);
const count = z.int().min(1);
const base = (severity: "blocking" | "major" | "minor") => ({
  enabled: z.boolean().default(true),
  severity: auditSeveritySchema.default(severity),
});

export const checkSettingsSchema = z.strictObject({
  /** The prose is in the book's script (catches drift into English or the prompt language). */
  language: z
    .strictObject({
      ...base("blocking"),
      /** Below this share of paragraphs in the book's script, the whole chapter is wrong. */
      minShare: share.default(0.7),
      /** A paragraph with less than this share of its letters in the script is foreign. */
      paragraphShare: share.default(0.5),
      paragraphSeverity: auditSeveritySchema.default("major"),
      /** Paragraphs with fewer letters than this are skipped (names, "OK.", …). */
      minLetters: count.default(20),
      maxReports: count.default(5),
    })
    .prefault({}),
  /** Phrases from `lexicons/<lang>/cliches.txt`. */
  lexicon: z.strictObject({ ...base("minor"), maxReports: count.default(10) }).prefault({}),
  /** Sentences that start the same way too often. */
  openers: z
    .strictObject({
      ...base("minor"),
      /** A word from `overused-openers.txt` that starts this many sentences or more. */
      minCount: count.default(3),
      /** Any first word that starts more than this share of sentences. */
      maxShare: share.default(0.25),
      /** The share rule only applies to chapters with at least this many sentences. */
      minSentences: count.default(20),
    })
    .prefault({}),
  /** Long word sequences repeated from recent chapters or within the draft. */
  repetition: z
    .strictObject({
      ...base("major"),
      /** Sequence length: in words for spaced scripts, in characters for the others. */
      length: z
        .strictObject({ words: count.default(8), characters: count.default(16) })
        .prefault({}),
      /** How many earlier chapters to compare with. */
      chapters: z.int().min(0).default(3),
      maxReports: count.default(5),
    })
    .prefault({}),
  /** The share of the text inside dialogue. null turns a bound off. */
  dialogue: z
    .strictObject({
      ...base("minor"),
      min: share.nullable().default(null),
      max: share.nullable().default(0.8),
      /** Opening and closing quote marks, as two-character strings. */
      quotes: z
        .array(z.string().refine((pair) => [...pair].length === 2))
        .default(["“”", "«»", "„“", "「」", "『』", '""', "‹›"]),
      /** A paragraph starting with one of these is dialogue (as in Spanish or Russian). */
      dashes: z.array(z.string().min(1)).default(["—", "―"]),
    })
    .prefault({}),
});

export type CheckSettings = z.output<typeof checkSettingsSchema>;

export const DEFAULT_CHECK_SETTINGS: CheckSettings = checkSettingsSchema.parse({});
