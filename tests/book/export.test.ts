import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadChapterRules } from "../../src/book/chapter-rules.ts";
import {
  exportEpub,
  exportMarkdown,
  exportText,
  exportToFile,
  plainText,
  proseToXhtml,
  textDirection,
  type ExportInput,
} from "../../src/book/export.ts";
import { bookSchema } from "../../src/book/schema.ts";
import { buildZip, crc32, readZip } from "../../src/io/zip.ts";
import { commitDelta } from "../../src/state/store.ts";
import { delta } from "../state/fixtures.ts";
import { pipelineProject } from "../pipeline/helpers.ts";
import { useEnglish } from "../helpers.ts";

beforeAll(useEnglish);

const now = new Date("2026-10-19T09:00:00Z");

async function input(language: string, chapters: string[], author: string | null = null) {
  const book = bookSchema.parse({ title: "Harbor Light", language, author });
  return {
    id: "harbor",
    book,
    chapters: chapters.map((text, i) => ({ number: i + 1, text })),
    rules: await loadChapterRules("/nowhere", language),
    now,
  } satisfies ExportInput;
}

describe("zip writer", () => {
  it("computes the standard CRC-32", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("writes entries that read back, with UTF-8 names", () => {
    const zip = buildZip([
      { name: "mimetype", data: "application/epub+zip" },
      { name: "章/一.txt", data: "灯塔" },
    ]);
    // A ZIP starts with a local file header.
    expect([...zip.subarray(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    const entries = readZip(zip).map((e) => ({
      name: e.name,
      text: new TextDecoder().decode(e.data as Uint8Array),
    }));
    expect(entries).toEqual([
      { name: "mimetype", text: "application/epub+zip" },
      { name: "章/一.txt", text: "灯塔" },
    ]);
  });
});

describe("export formats", () => {
  it("titles chapters from their heading, or from chapters.yaml in the book's language", async () => {
    const en = await input("en", ["# The Letter\n\nMira found it.", "No heading here."]);
    expect(exportMarkdown(en)).toBe(
      "# Harbor Light\n\n## The Letter\n\nMira found it.\n\n## Chapter 2\n\nNo heading here.\n",
    );
    const zh = await input("zh-Hans", ["她找到了信。"]);
    expect(exportMarkdown(zh)).toContain("## 第1章");
  });

  it("moves headings inside a chapter one level down", async () => {
    const md = exportMarkdown(await input("en", ["# One\n\n## A scene\n\nText."]));
    expect(md).toContain("### A scene");
  });

  it("removes Markdown marks from plain text, but not apostrophes or snake_case", () => {
    expect(plainText("## Scene\n\nShe was **very** *sure*, it's _fine_ in snake_case.")).toBe(
      "Scene\n\nShe was very sure, it's fine in snake_case.",
    );
    expect(exportText({ ...exportInputStub(), chapters: [] })).toBe("Harbor Light\n");
  });

  it("turns prose into XHTML: paragraphs, emphasis, scene breaks, escaping", () => {
    expect(proseToXhtml("She said *no* & left.\n\n* * *\n\n<b>Then</b>\nmore")).toBe(
      '<p>She said <em>no</em> &amp; left.</p>\n<hr class="scene" />\n<p>&lt;b&gt;Then&lt;/b&gt;<br />more</p>',
    );
    // Web serials often have one paragraph per line.
    expect(proseToXhtml("第一段。\n第二段。")).toBe("<p>第一段。</p>\n<p>第二段。</p>");
  });

  it("knows which languages read right to left", () => {
    expect(textDirection("ar")).toBe("rtl");
    expect(textDirection("he")).toBe("rtl");
    expect(textDirection("zh-Hans")).toBe("ltr");
  });

  it("builds an EPUB 3 with mimetype first, a table of contents and the book's language", async () => {
    const epub = exportEpub(
      await input("ar", ["# الرسالة\n\nوجدت ميرا الرسالة.", "نص الفصل الثاني."], "Mira Writer"),
    );
    const entries = readZip(epub);
    expect(entries[0]?.name).toBe("mimetype");
    const text = (name: string) =>
      new TextDecoder().decode(entries.find((e) => e.name === name)?.data as Uint8Array);
    const opf = text("OEBPS/content.opf");
    expect(opf).toContain("<dc:language>ar</dc:language>");
    expect(opf).toContain("<dc:creator>Mira Writer</dc:creator>");
    expect(opf).toContain('page-progression-direction="rtl"');
    expect(opf).toContain('<meta property="dcterms:modified">2026-10-19T09:00:00Z</meta>');
    expect(text("OEBPS/nav.xhtml")).toContain('<a href="chapter-0002.xhtml">الفصل 2</a>');
    expect(text("OEBPS/chapter-0001.xhtml")).toContain('lang="ar" xml:lang="ar" dir="rtl"');
    expect(text("META-INF/container.xml")).toContain('full-path="OEBPS/content.opf"');
  });

  it("writes the committed chapters to books/<id>/exports/", async () => {
    const project = await pipelineProject("assisted");
    const { root, paths, book } = project;
    await expect(
      exportToFile(root, paths, book, { format: "md", from: null, to: null, out: null }),
    ).rejects.toThrow("book.export.noChapters");
    // Pretend two chapters were committed.
    for (const n of [1, 2]) {
      await writeFile(path.join(paths.chapters, `000${n}.md`), `# Part ${n}\n\nText ${n}.`);
      await commitDelta(paths, delta(n, []), { language: "en" });
    }
    const result = await exportToFile(root, paths, book, {
      format: "txt",
      from: 2,
      to: null,
      out: null,
    });
    expect(result).toEqual({
      file: path.join(paths.dir, "exports", `${paths.id}.txt`),
      chapters: 1,
    });
    expect(await readFile(result.file, "utf8")).toBe("Harbor Light\n\n\nPart 2\n\n\nText 2.\n");
  });
});

function exportInputStub(): ExportInput {
  return {
    id: "harbor",
    book: bookSchema.parse({ title: "Harbor Light", language: "en" }),
    chapters: [],
    rules: { split: [], title: "{n}" },
  };
}
