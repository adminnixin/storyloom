import { z } from "zod";
import { canonicalizeLocale } from "../i18n/locale.ts";

export const BOOK_MODES = ["autonomous", "assisted", "copilot"] as const;

const range = z
  .strictObject({ min: z.int().min(1), max: z.int().min(1) })
  .refine((value) => value.min <= value.max, {
    params: { i18nKey: "book.error.badRange" },
  });

/** `books/<id>/book.yaml`. */
export const bookSchema = z.strictObject({
  title: z.string().min(1),
  /** The language the book is written in: a BCP-47 tag such as en, zh-Hans or pt-BR. */
  language: z.string().refine((value) => canonicalizeLocale(value) !== undefined, {
    params: { i18nKey: "config.error.invalidLocale" },
  }),
  genre: z.string().nullable().default(null),
  /** Shown in exports (the e-book's author). */
  author: z.string().nullable().default(null),
  /** autonomous: commits on its own; assisted: asks before each commit; copilot: you write. */
  mode: z.enum(BOOK_MODES).default("assisted"),
  /** auto = words for space-separated scripts, characters for CJK, Thai, Lao, Khmer, Myanmar. */
  lengthUnit: z.enum(["auto", "words", "characters"]).default("auto"),
  target: z
    .strictObject({
      chapters: z.int().min(1).nullable().default(null),
      chapterLength: range.default({ min: 2000, max: 3500 }),
    })
    .prefault({}),
  created: z.string().nullable().default(null),
});

export type BookConfig = z.output<typeof bookSchema>;
export type BookMode = (typeof BOOK_MODES)[number];
