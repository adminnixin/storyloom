/**
 * `storyloom export`: the committed chapters as one Markdown file, plain text, or an EPUB 3
 * e-book. Everything here builds the file in memory; the caller writes it.
 */
import { createHash } from "node:crypto";
import path from "node:path";
import type { MessageVars } from "../i18n/index.ts";
import { writeFileAtomic } from "../io/fs.ts";
import { buildZip } from "../io/zip.ts";
import { loadState } from "../state/store.ts";
import { chapterTitle, loadChapterRules, type ChapterRules } from "./chapter-rules.ts";
import { loadChapters } from "./chapters.ts";
import type { BookPaths } from "./paths.ts";
import type { BookConfig } from "./schema.ts";

export const EXPORT_FORMATS = ["md", "txt", "epub"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export interface ExportChapter {
  number: number;
  text: string;
}

export interface ExportInput {
  id: string;
  book: BookConfig;
  chapters: readonly ExportChapter[];
  rules: ChapterRules;
  now?: Date;
}

/** A chapter split into its title and its body. */
interface Parsed {
  number: number;
  title: string;
  body: string;
}

const COMMENT = /<!--[\s\S]*?-->/gu;
const HEADING = /^#[ \t]+(.+?)[ \t]*#*[ \t]*$/u;

function parseChapter(chapter: ExportChapter, rules: ChapterRules): Parsed {
  const text = chapter.text.normalize("NFC").replace(COMMENT, "").trim();
  const [first = "", ...rest] = text.split(/\r?\n/u);
  const heading = HEADING.exec(first.trim());
  if (heading?.[1])
    return { number: chapter.number, title: heading[1], body: rest.join("\n").trim() };
  return { number: chapter.number, title: chapterTitle(rules, chapter.number), body: text };
}

export function exportMarkdown(input: ExportInput): string {
  const parts = [`# ${input.book.title}`];
  if (input.book.author) parts.push(input.book.author);
  for (const chapter of input.chapters.map((c) => parseChapter(c, input.rules))) {
    // Headings inside a chapter move down one level, under the chapter's own.
    const body = chapter.body.replace(/^(#{1,5})(?=[ \t])/gmu, "#$1");
    parts.push(`## ${chapter.title}`, body);
  }
  return `${parts.join("\n\n")}\n`;
}

/** Markdown marks removed: headings, emphasis, scene-break rules stay as text. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/^#{1,6}[ \t]+/gmu, "")
    .replace(/(\*\*|__)(.+?)\1/gu, "$2")
    .replace(/(?<![\p{L}\p{N}])([*_])(?!\s)(.+?)(?<!\s)\1(?![\p{L}\p{N}])/gu, "$2");
}

export function exportText(input: ExportInput): string {
  const parts = [input.book.title];
  if (input.book.author) parts.push(input.book.author);
  for (const chapter of input.chapters.map((c) => parseChapter(c, input.rules)))
    parts.push(chapter.title, plainText(chapter.body));
  return `${parts.join("\n\n\n")}\n`;
}

const escapeXml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** Bold and italics inside a paragraph, after escaping. */
function inline(text: string): string {
  return escapeXml(text)
    .replace(/(\*\*|__)(.+?)\1/gu, "<strong>$2</strong>")
    .replace(/(?<![\p{L}\p{N}])([*_])(?!\s)(.+?)(?<!\s)\1(?![\p{L}\p{N}])/gu, "<em>$2</em>");
}

const SCENE_BREAK = /^(?:[-*_][ \t]*){3,}$|^[*＊※◇◆·•][ \t]*(?:[*＊※◇◆·•][ \t]*){2,}$/u;

/** Paragraphs, headings and scene breaks as XHTML. Enough for prose; not a full Markdown. */
export function proseToXhtml(markdown: string): string {
  const blocks = /\n[^\S\n]*\n/u.test(markdown)
    ? markdown.split(/\n[^\S\n]*\n\s*/u)
    : markdown.split(/\n\s*/u);
  return blocks
    .map((block) => block.trim())
    .filter((block) => block !== "")
    .map((block) => {
      const heading = /^(#{1,6})[ \t]+(.+)$/u.exec(block);
      if (heading?.[1] && heading[2]) {
        const level = Math.min(6, heading[1].length + 1);
        return `<h${level}>${inline(heading[2])}</h${level}>`;
      }
      if (SCENE_BREAK.test(block)) return `<hr class="scene" />`;
      return `<p>${block.split(/\r?\n/u).map(inline).join("<br />")}</p>`;
    })
    .join("\n");
}

const RTL_SCRIPTS = new Set(["Arab", "Hebr", "Thaa", "Syrc", "Nkoo", "Adlm", "Mand", "Samr"]);

export function textDirection(language: string): "ltr" | "rtl" {
  try {
    const script = new Intl.Locale(language).maximize().script;
    return script !== undefined && RTL_SCRIPTS.has(script) ? "rtl" : "ltr";
  } catch {
    return "ltr";
  }
}

/** A stable id for the book, so re-exports replace the old copy in e-book apps. */
function bookUuid(id: string, title: string): string {
  const hex = createHash("sha1").update(`storyloom:${id}:${title}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function page(language: string, dir: string, title: string, body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${escapeXml(language)}" xml:lang="${escapeXml(language)}" dir="${dir}">
<head>
<meta charset="UTF-8" />
<title>${escapeXml(title)}</title>
<link rel="stylesheet" type="text/css" href="style.css" />
</head>
<body>
${body}
</body>
</html>
`;
}

const STYLE = `body { margin: 0 5%; line-height: 1.6; }
h1, h2 { text-align: center; margin: 2em 0 1em; font-weight: normal; }
p { margin: 0; text-indent: 1.5em; }
h1 + p, h2 + p, hr + p { text-indent: 0; }
hr.scene { border: 0; text-align: center; margin: 1.5em 0; }
hr.scene::after { content: "* * *"; }
.title-page { text-align: center; margin-top: 30%; }
.title-page p { text-indent: 0; margin-top: 2em; }
`;

export function exportEpub(input: ExportInput): Uint8Array {
  const { book } = input;
  const language = book.language;
  const dir = textDirection(language);
  const now = input.now ?? new Date();
  const modified = now.toISOString().replace(/\.\d+Z$/u, "Z");
  const chapters = input.chapters.map((c) => parseChapter(c, input.rules));
  const fileOf = (n: number) => `chapter-${String(n).padStart(4, "0")}.xhtml`;

  const titlePage = page(
    language,
    dir,
    book.title,
    `<section class="title-page" epub:type="titlepage">
<h1>${escapeXml(book.title)}</h1>
${book.author ? `<p>${escapeXml(book.author)}</p>` : ""}
</section>`,
  );
  const nav = page(
    language,
    dir,
    book.title,
    `<nav epub:type="toc" id="toc">
<h1>${escapeXml(book.title)}</h1>
<ol>
${chapters.map((c) => `<li><a href="${fileOf(c.number)}">${escapeXml(c.title)}</a></li>`).join("\n")}
</ol>
</nav>`,
  );
  const pages = chapters.map((c) => ({
    name: fileOf(c.number),
    text: page(
      language,
      dir,
      c.title,
      `<section epub:type="chapter">
<h2>${inline(c.title)}</h2>
${proseToXhtml(c.body)}
</section>`,
    ),
  }));

  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="${escapeXml(language)}" dir="${dir}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="book-id">urn:uuid:${bookUuid(input.id, book.title)}</dc:identifier>
<dc:title>${escapeXml(book.title)}</dc:title>
<dc:language>${escapeXml(language)}</dc:language>
${book.author ? `<dc:creator>${escapeXml(book.author)}</dc:creator>\n` : ""}<meta property="dcterms:modified">${modified}</meta>
</metadata>
<manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />
<item id="style" href="style.css" media-type="text/css" />
<item id="title" href="title.xhtml" media-type="application/xhtml+xml" />
${pages.map((p, i) => `<item id="c${i + 1}" href="${p.name}" media-type="application/xhtml+xml" />`).join("\n")}
</manifest>
<spine${dir === "rtl" ? ' page-progression-direction="rtl"' : ""}>
<itemref idref="title" />
<itemref idref="nav" linear="no" />
${pages.map((_, i) => `<itemref idref="c${i + 1}" />`).join("\n")}
</spine>
</package>
`;
  const container = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles>
<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml" />
</rootfiles>
</container>
`;

  return buildZip(
    [
      // Must be first and stored: readers check these bytes to know it is an EPUB.
      { name: "mimetype", data: "application/epub+zip" },
      { name: "META-INF/container.xml", data: container },
      { name: "OEBPS/content.opf", data: opf },
      { name: "OEBPS/nav.xhtml", data: nav },
      { name: "OEBPS/title.xhtml", data: titlePage },
      { name: "OEBPS/style.css", data: STYLE },
      ...pages.map((p) => ({ name: `OEBPS/${p.name}`, data: p.text })),
    ],
    now,
  );
}

export function exportBook(input: ExportInput, format: ExportFormat): string | Uint8Array {
  switch (format) {
    case "md":
      return exportMarkdown(input);
    case "txt":
      return exportText(input);
    case "epub":
      return exportEpub(input);
  }
}

export interface ExportOptions {
  format: ExportFormat;
  /** First and last chapter; null means from the start / to the end. */
  from: number | null;
  to: number | null;
  /** The file to write; null means books/<id>/exports/<id>.<format>. */
  out: string | null;
  now?: Date;
}

export interface ExportResult {
  file: string;
  chapters: number;
}

/** Loads the committed chapters, builds the export and writes it atomically. */
export async function exportToFile(
  root: string,
  paths: BookPaths,
  book: BookConfig,
  options: ExportOptions,
): Promise<ExportResult> {
  const last = (await loadState(paths.state)).lastChapter;
  const from = Math.max(1, options.from ?? 1);
  const to = Math.min(last, options.to ?? last);
  const chapters = await loadChapters(paths, to, from);
  if (chapters.length === 0) throw new ExportError("book.export.noChapters", { from, to });
  const rules = await loadChapterRules(root, book.language);
  const data = exportBook(
    { id: paths.id, book, chapters, rules, ...(options.now ? { now: options.now } : {}) },
    options.format,
  );
  const file = options.out ?? path.join(paths.dir, "exports", `${paths.id}.${options.format}`);
  await writeFileAtomic(file, data);
  return { file, chapters: chapters.length };
}

/** Nothing to export, as a UI message key. */
export class ExportError extends Error {
  readonly messageKey: string;
  readonly vars: MessageVars;

  constructor(messageKey: string, vars: MessageVars) {
    super(messageKey);
    this.name = "ExportError";
    this.messageKey = messageKey;
    this.vars = vars;
  }
}
