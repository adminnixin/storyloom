import { readTextFileIfExists } from "../io/fs.ts";
import { chapterFile, type BookPaths } from "./paths.ts";

/** The committed chapters `from`..`upTo` that exist on disk, in order, as NFC text. */
export async function loadChapters(
  paths: BookPaths,
  upTo: number,
  from = 1,
): Promise<{ number: number; text: string }[]> {
  const chapters: { number: number; text: string }[] = [];
  for (let number = Math.max(1, from); number <= upTo; number++) {
    const text = await readTextFileIfExists(chapterFile(paths, number));
    if (text !== undefined) chapters.push({ number, text: text.normalize("NFC") });
  }
  return chapters;
}
