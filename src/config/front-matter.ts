import matter from "gray-matter";

/** Front matter is never parsed by gray-matter itself: parseYaml does it, with line numbers. */
const SPLIT_ONLY = { engines: { yaml: () => ({}) } };

/**
 * Splits YAML front matter (between `---` lines) from Markdown text.
 * Passing options also bypasses gray-matter's content cache, whose cached results lose
 * the raw front matter when the same text is read twice.
 */
export function splitFrontMatter(text: string): { matter: string; content: string } {
  const file = matter(text, SPLIT_ONLY);
  return { matter: file.matter, content: file.content };
}
