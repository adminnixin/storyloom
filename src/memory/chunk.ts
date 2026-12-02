/**
 * Cuts chapters into passages for retrieval. Passages are whole sentences, about
 * `length` units long (words or characters, by the book's length unit), and prefer to
 * end where a paragraph ends.
 */
import { countLength, type LengthUnit } from "../i18n/segment.ts";

export interface Passage {
  chapter: number;
  /** Position of the passage in its chapter, from 0. */
  index: number;
  /** Where the passage starts in the chapter's NFC text. */
  start: number;
  text: string;
}

export interface ChunkOptions {
  length: number;
  unit: LengthUnit;
  language: string;
}

const PARAGRAPH_END = /\n[^\S\n]*\n\s*$/u;

export function chunkChapter(chapter: number, text: string, options: ChunkOptions): Passage[] {
  const normalized = text.normalize("NFC");
  const segmenter = new Intl.Segmenter(options.language, { granularity: "sentence" });
  const passages: Passage[] = [];
  let start = 0;
  let end = 0;
  let size = 0;

  const close = () => {
    const piece = normalized.slice(start, end);
    const trimmed = piece.trim();
    if (trimmed !== "")
      passages.push({
        chapter,
        index: passages.length,
        start: start + (piece.length - piece.trimStart().length),
        text: trimmed,
      });
    start = end;
    size = 0;
  };

  for (const { segment, index } of segmenter.segment(normalized)) {
    end = index + segment.length;
    size += countLength(segment, options.unit, options.language);
    if (size >= options.length || (PARAGRAPH_END.test(segment) && size >= options.length / 2))
      close();
  }
  end = normalized.length;
  close();
  return passages;
}
