import { describe, expect, it } from "vitest";
import { countLength } from "../../src/i18n/segment.ts";
import { Bm25Index } from "../../src/memory/bm25.ts";
import { chunkChapter } from "../../src/memory/chunk.ts";
import { buildMemory, chapterQuery } from "../../src/memory/retrieve.ts";
import { createTokenizer } from "../../src/memory/tokenize.ts";
import { emptyState, type StoryState } from "../../src/state/schema.ts";
import { intent } from "../pipeline/helpers.ts";

describe("tokenizer", () => {
  it("folds case with the book's locale and keeps accents and non-Latin words", () => {
    expect(createTokenizer("es")("José abrió la Puerta.")).toEqual([
      "josé",
      "abrió",
      "la",
      "puerta",
    ]);
    // Turkish dotted capital I folds to "i", not "i̇".
    expect(createTokenizer("tr")("İstanbul")).toEqual(["istanbul"]);
    expect(createTokenizer("ar")("وجد محمد الرسالة")).toEqual(["وجد", "محمد", "الرسالة"]);
  });

  it("adds character bigrams for scripts without spaces", () => {
    const tokens = createTokenizer("zh-Hans")("林黛玉进贾府");
    expect(tokens).toContain("黛玉");
    expect(tokens).toContain("贾府");
    expect(createTokenizer("en")("no bigrams here")).toEqual(["no", "bigrams", "here"]);
  });
});

describe("BM25", () => {
  const index = (language: string, docs: string[]) => {
    const bm25 = new Bm25Index<number>(createTokenizer(language));
    docs.forEach((text, i) => bm25.add(i, text));
    return bm25;
  };

  it("ranks the matching document first in every script", () => {
    const cases: [string, string[], string][] = [
      ["en", ["The harbor was quiet.", "Mira found a letter under the lamp."], "letter lamp"],
      ["zh-Hans", ["港口很安静。", "林黛玉在灯下发现了一封信。"], "黛玉的信"],
      ["ja", ["港は静かだった。", "さくらはランプの下で手紙を見つけた。"], "さくらの手紙"],
      [
        "es",
        ["El puerto estaba tranquilo.", "José encontró una carta bajo la lámpara."],
        "carta de José",
      ],
      ["ar", ["كان الميناء هادئا.", "وجد محمد الرسالة تحت المصباح."], "رسالة محمد"],
    ];
    for (const [language, docs, query] of cases)
      expect(index(language, docs).search(query, 5)[0]?.item, language).toBe(1);
  });

  it("returns nothing for a query that matches nothing, and honours the filter and limit", () => {
    const bm25 = index("en", ["a red boat", "a red door", "a red lamp"]);
    expect(bm25.search("zebra", 5)).toEqual([]);
    expect(bm25.search("red", 2)).toHaveLength(2);
    expect(bm25.search("red", 5, (item) => item !== 0).map((hit) => hit.item)).toEqual([1, 2]);
  });
});

describe("chunking", () => {
  const english = Array.from(
    { length: 12 },
    (_, i) => `Sentence number ${i + 1} is here.${i % 4 === 3 ? "\n\n" : " "}`,
  ).join("");

  it("cuts whole sentences of about the target length, preferring paragraph ends", () => {
    const passages = chunkChapter(3, english, { length: 20, unit: "words", language: "en" });
    expect(passages.length).toBeGreaterThan(1);
    for (const passage of passages) {
      expect(passage.chapter).toBe(3);
      expect(passage.text.endsWith(".")).toBe(true);
      expect(english.slice(passage.start).startsWith(passage.text)).toBe(true);
    }
    expect(passages.map((p) => p.index)).toEqual(passages.map((_, i) => i));
    // Nothing is lost.
    const words = (text: string) => countLength(text, "words", "en");
    expect(passages.reduce((sum, p) => sum + words(p.text), 0)).toBe(words(english));
  });

  it("counts characters for Chinese", () => {
    const text = "她走上灯塔。她在灯下发现了一封信。她读了两遍。她把信藏起来了。";
    const passages = chunkChapter(1, text, { length: 10, unit: "characters", language: "zh-Hans" });
    expect(passages.map((p) => p.text).join("")).toBe(text);
    expect(passages.length).toBeGreaterThan(1);
  });
});

describe("recall", () => {
  const state: StoryState = {
    ...emptyState(),
    characters: [
      {
        id: "mira",
        name: "Mira",
        aliases: ["the keeper's daughter"],
        status: "alive",
        statusSince: 0,
        location: null,
        knowledge: [{ fact: "The letter has no signature.", since: 1, source: null }],
        inventory: [],
        relationships: [],
        emotion: null,
        introducedIn: 0,
        lastSeenIn: 1,
      },
      {
        id: "tom",
        name: "Tom",
        aliases: [],
        status: "alive",
        statusSince: 0,
        location: null,
        knowledge: [{ fact: "Someone left a letter in the lamp room.", since: 2, source: null }],
        inventory: [],
        relationships: [],
        emotion: null,
        introducedIn: 0,
        lastSeenIn: 2,
      },
    ],
    threads: [
      {
        id: "letter",
        title: "Who wrote the letter?",
        status: "open",
        introducedIn: 1,
        lastAdvancedIn: 1,
        payoff: null,
        notes: [],
      },
    ],
    timeline: [
      {
        id: "storm",
        chapter: 2,
        when: "that night",
        summary: "A storm broke the lamp.",
        participants: ["tom"],
        location: null,
      },
    ],
  };
  const chapters = [
    { number: 1, text: "Mira found the letter under the lamp.\n\nShe hid it in her coat." },
    { number: 2, text: "The storm came at night.\n\nTom saw the letter on the stairs." },
  ];
  const memory = buildMemory({ chapters, state, language: "en", unit: "words", chunkLength: 5 });

  it("finds past passages and facts that match the chapter's plan", () => {
    const query = chapterQuery(intent, state);
    expect(query).toContain("Who wrote the letter?");
    expect(query).toContain("the keeper's daughter");

    const { passages, facts } = memory.recall(query, { passages: 3, facts: 5, castIds: ["mira"] });
    expect(passages.length).toBeGreaterThan(0);
    expect(passages[0]?.text).toContain("letter");
    // Mira's own knowledge is already on her card; Tom's is recalled.
    expect(facts.map((f) => f.text)).toContain("Someone left a letter in the lamp room.");
    expect(facts.map((f) => f.text)).not.toContain("The letter has no signature.");
    const storm = memory.recall("storm lamp", { passages: 0, facts: 5 }).facts[0];
    expect(storm).toMatchObject({
      kind: "event",
      chapter: 2,
      subjects: ["Tom"],
      when: "that night",
    });
  });

  it("skips passages that are already in the prompt as the previous chapter's end", () => {
    const options = { passages: 10, facts: 0 };
    const all = memory.recall("letter", options).passages;
    expect(all.some((p) => p.chapter === 2 && p.text.includes("Tom saw"))).toBe(true);
    const skipped = memory.recall("letter", {
      ...options,
      skip: [{ number: 2, tail: "Tom saw the letter on the stairs." }],
    }).passages;
    expect(skipped.some((p) => p.text.includes("Tom saw"))).toBe(false);
    expect(skipped.some((p) => p.chapter === 1)).toBe(true);
  });
});
