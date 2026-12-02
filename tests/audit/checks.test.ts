import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { dialogueShare, checkDialogue } from "../../src/audit/dialogue.ts";
import {
  runTextChecks,
  DEFAULT_CHECK_SETTINGS,
  type CheckSettings,
} from "../../src/audit/index.ts";
import { checkLanguage, scriptPattern, scriptShare } from "../../src/audit/language.ts";
import {
  checkCliches,
  checkOpeners,
  lexiconTags,
  loadLexicon,
  parseLexicon,
} from "../../src/audit/lexicon.ts";
import { checkRepetition } from "../../src/audit/repetition.ts";
import { paragraphs, sentences } from "../../src/audit/text.ts";
import { loadAuditSettings } from "../../src/pipeline/audits.ts";
import { makeTempDir, useEnglish } from "../helpers.ts";

beforeAll(useEnglish);

const S: CheckSettings = DEFAULT_CHECK_SETTINGS;

describe("text helpers", () => {
  it("splits paragraphs on blank lines, or on lines when there are none", () => {
    expect(paragraphs("One.\n\n  Two\nstill two.\n\n\nThree.").map((p) => p.text)).toEqual([
      "One.",
      "Two\nstill two.",
      "Three.",
    ]);
    expect(paragraphs("第一段。\n第二段。").map((p) => p.text)).toEqual(["第一段。", "第二段。"]);
    const text = "A.\n\nB.";
    for (const p of paragraphs(text))
      expect(text.slice(p.start, p.start + p.text.length)).toBe(p.text);
  });

  it("finds sentences in scripts without spaces", () => {
    expect(sentences("他走了。她笑了！", "zh-Hans").map((s) => s.text)).toEqual([
      "他走了。",
      "她笑了！",
    ]);
  });
});

describe("language check", () => {
  it("knows the script of each book language", () => {
    const share = (text: string, lang: string) => scriptShare(text, scriptPattern(lang)!).share;
    expect(share("Hola, ¿qué tal?", "es")).toBe(1);
    expect(share("彼はそっと扉を開けた。", "ja")).toBe(1);
    expect(share("他轻轻推开了门。", "zh-Hans")).toBe(1);
    expect(share("فتح الباب بهدوء", "ar")).toBe(1);
    expect(share("She opened the door", "ar")).toBe(0);
  });

  it("blocks a chapter written in the wrong language", () => {
    const issues = checkLanguage(
      "She opened the door and walked into the dark hall without a word.",
      "zh-Hans",
      S.language,
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      dimension: "language",
      severity: "blocking",
      location: null,
    });
  });

  it("reports a paragraph that drifted into English", () => {
    const text = [
      "夜深了，港口的灯一盏一盏熄灭。米拉站在码头上，看着远处的灯塔，久久没有说话。她想起了父亲留下的那封信。",
      "She remembered the letter her father had left her, and the promise she had made that night.",
      "风从海面吹来，带着咸咸的味道。她把信折好，放回口袋，转身走回了小镇。街道上空无一人。",
      "第二天清晨，渔船陆续出海。米拉坐在窗边，一遍又一遍地读着那封信，直到太阳升起。",
    ].join("\n\n");
    const issues = checkLanguage(text, "zh-Hans", S.language);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: "major", location: "paragraph 2" });
    expect(issues[0]?.evidence).toMatch(/^She remembered/u);
  });

  it("lets Latin names and short lines through", () => {
    const text = "米拉在 Harbor Light 酒馆里坐了一整夜，等着那个从未出现的人。\n\nOK.";
    expect(checkLanguage(text, "zh-Hans", S.language)).toEqual([]);
  });
});

describe("lexicon checks", () => {
  it("reads lexicon files, skipping comments and blank lines", () => {
    expect(parseLexicon("# note\n\nsuddenly\r\n  time stood still \n")).toEqual([
      "suddenly",
      "time stood still",
    ]);
    expect(lexiconTags("zh-Hans-CN")).toEqual(["zh-Hans-CN", "zh-Hans", "zh"]);
    expect(lexiconTags("es")).toEqual(["es", "es-Latn"]);
  });

  it("finds the shipped lexicon and prefers a project's own", async () => {
    const root = await makeTempDir();
    expect((await loadLexicon(root, "zh-Hans")).cliches).toContain("倒吸一口凉气");
    expect((await loadLexicon(root, "ar")).cliches).toBeNull();
    await mkdir(path.join(root, "lexicons", "en"), { recursive: true });
    await writeFile(path.join(root, "lexicons", "en", "cliches.txt"), "purple prose\n");
    const own = await loadLexicon(root, "en-GB");
    expect(own.cliches).toEqual(["purple prose"]);
    expect(own.openers).toContain("suddenly");
  });

  it("matches whole phrases, ignoring case, and counts them", () => {
    const text = "Time stood still. Then time stood still again. The bystander stood.";
    const issues = checkCliches(text, "en", ["time stood still", "stand"], S.lexicon);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.suggestion).toContain("used 2×");
    expect(issues[0]?.evidence).toBe("Time stood still.");
  });

  it("matches phrases inside unspaced scripts", () => {
    const issues = checkCliches("他不由得倒吸一口凉气。", "zh-Hans", ["倒吸一口凉气"], S.lexicon);
    expect(issues).toHaveLength(1);
  });

  it("uses the book's locale to fold case", () => {
    // In Turkish, "I" lower-cases to "ı", so "IŞIK" matches "ışık" but not "isik".
    expect(checkCliches("IŞIK söndü.", "tr", ["ışık"], S.lexicon)).toHaveLength(1);
  });

  it("flags listed and over-used sentence openers", () => {
    const text =
      "Suddenly it rained. Suddenly a dog barked. “Suddenly,” she said, “I knew.” He left.";
    const issues = checkOpeners(text, "en", ["suddenly"], S.openers);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.suggestion).toContain('3 of 4 sentences start with "suddenly"');

    const she = Array.from({ length: 20 }, (_, i) =>
      i % 2 === 0 ? "She ran." : "Rain fell.",
    ).join(" ");
    const share = checkOpeners(she, "en", null, S.openers);
    expect(share.map((issue) => issue.suggestion)).toEqual([
      '10 of 20 sentences start with "she". Vary how sentences begin.',
      '10 of 20 sentences start with "rain". Vary how sentences begin.',
    ]);
  });
});

describe("repetition check", () => {
  const earlier = [
    {
      number: 2,
      text: "The lighthouse keeper climbed the stairs one by one, counting each step in the dark.",
    },
  ];

  it("finds a long passage copied from a recent chapter", () => {
    const draft =
      "Night again. The lighthouse keeper climbed the stairs one by one, counting each step in the dark. Then he slept.";
    const issues = checkRepetition(draft, "en", "words", earlier, S.repetition);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.evidence).toBe(
      "The lighthouse keeper climbed the stairs one by one, counting each step in the dark",
    );
    expect(issues[0]?.suggestion).toContain("chapter 2");
  });

  it("finds a passage the draft repeats itself, in characters for Chinese", () => {
    const line = "灯塔看守人一级一级地爬上楼梯在黑暗中数着台阶";
    const issues = checkRepetition(
      `${line}。风很大。${line}。`,
      "zh-Hans",
      "characters",
      [],
      S.repetition,
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]?.suggestion).toContain("appears twice");
  });

  it("ignores short shared phrases", () => {
    const draft = "He climbed the stairs one by one and stopped.";
    expect(checkRepetition(draft, "en", "words", earlier, S.repetition)).toEqual([]);
  });
});

describe("dialogue check", () => {
  it("measures dialogue in several quoting styles", () => {
    const marks = S.dialogue;
    // Visible characters inside the marks / all visible characters (marks not counted).
    expect(dialogueShare("“Go,” she said.", "en", marks)).toBeCloseTo(3 / 11, 3);
    expect(dialogueShare("「行こう」と彼は言った。", "ja", marks)).toBeCloseTo(3 / 10, 3);
    expect(dialogueShare("„Komm“, sagte sie.", "de", marks)).toBeCloseTo(4 / 14, 3);
    expect(dialogueShare("—Vámonos —dijo ella.", "es", marks)).toBe(1);
    expect(dialogueShare("«Vamos», dijo.", "es", marks)).toBeCloseTo(5 / 11, 3);
    // An apostrophe is not a quote.
    expect(dialogueShare("It's Mira's boat.", "en", marks)).toBe(0);
  });

  it("reports a share outside the range", () => {
    const issues = checkDialogue("“Go.” “Now.” “Please.”", "en", S.dialogue);
    expect(issues[0]?.suggestion).toContain("at most 80%");
    expect(
      checkDialogue("Narration only.", "en", { ...S.dialogue, min: 0.1 })[0]?.suggestion,
    ).toContain("at least 10%");
  });
});

describe("all text checks", () => {
  it("stop at a chapter in the wrong language", () => {
    const issues = runTextChecks({
      text: "Suddenly the silence was deafening. Suddenly. Suddenly.",
      language: "ja",
      unit: "characters",
      lexicon: { cliches: ["the silence was deafening"], openers: ["suddenly"] },
      recent: [],
      settings: S,
    });
    expect(issues.map((issue) => issue.dimension)).toEqual(["language"]);
  });

  it("can be turned off one by one in audits/*.yaml", async () => {
    const root = await makeTempDir();
    await mkdir(path.join(root, "audits"));
    await writeFile(
      path.join(root, "audits", "zz-mine.yaml"),
      "checks:\n  dialogue: { enabled: false }\n  repetition: { length: { words: 5 } }\n",
    );
    const { checks } = await loadAuditSettings(root);
    expect(checks.dialogue.enabled).toBe(false);
    expect(checks.dialogue.max).toBe(0.8);
    expect(checks.repetition.length).toEqual({ words: 5, characters: 16 });
  });

  it("reports a bad setting with its file and line", async () => {
    const root = await makeTempDir();
    await mkdir(path.join(root, "audits"));
    await writeFile(
      path.join(root, "audits", "a.yaml"),
      "checks:\n  lexicon:\n    severity: loud\n",
    );
    await expect(loadAuditSettings(root)).rejects.toThrow(/a\.yaml/u);
  });
});
