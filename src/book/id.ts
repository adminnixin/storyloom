/**
 * Book ids are folder names. They keep letters of any script ("灯台守", "el-faro"), so
 * a title in any language gives a readable id, but avoid what breaks on some systems.
 */

const MAX_LENGTH = 64;
/** Names Windows reserves for devices, in any case and with any extension. */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/iu;

/** A folder-safe id from a title, e.g. "The Lighthouse!" → "the-lighthouse". */
export function bookIdFromTitle(title: string, language: string): string {
  const id = title
    .normalize("NFC")
    .toLocaleLowerCase(language)
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  const short = [...id].slice(0, MAX_LENGTH).join("").replace(/-+$/u, "");
  return short === "" || WINDOWS_RESERVED.test(short) ? `book-${short}`.replace(/-+$/u, "") : short;
}

/** Why an id cannot be used as a folder name, or undefined if it can. */
export function bookIdProblem(
  id: string,
): "empty" | "tooLong" | "badCharacters" | "reserved" | undefined {
  if (id === "") return "empty";
  if ([...id].length > MAX_LENGTH) return "tooLong";
  if (!/^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}_-]*$/u.test(id)) return "badCharacters";
  if (WINDOWS_RESERVED.test(id)) return "reserved";
  return undefined;
}
