/**
 * A rough token count, used only to keep prompts inside the model's context window.
 * Tokenizers differ between models, so this counts characters per script and divides by
 * an average "characters per token" for that script. Every ratio can be changed in
 * `context.charsPerToken` in the config.
 */

export const SCRIPT_GROUPS = [
  "latin",
  "cyrillic",
  "greek",
  "arabic",
  "hebrew",
  "indic",
  "thai",
  "han",
  "kana",
  "hangul",
  "other",
] as const;

export type ScriptGroup = (typeof SCRIPT_GROUPS)[number];

/** Average characters per token. Spaces and punctuation count with the words around them. */
export const DEFAULT_CHARS_PER_TOKEN: Readonly<Record<ScriptGroup, number>> = {
  latin: 4,
  cyrillic: 3,
  greek: 3,
  arabic: 2.5,
  hebrew: 2.5,
  indic: 2.5,
  thai: 2,
  han: 1,
  kana: 1,
  hangul: 1.5,
  other: 3,
};

const GROUPS: readonly [ScriptGroup, RegExp][] = [
  ["latin", /\p{Script=Latin}/u],
  ["han", /\p{Script=Han}/u],
  ["kana", /[\p{Script=Hiragana}\p{Script=Katakana}]/u],
  ["cyrillic", /\p{Script=Cyrillic}/u],
  ["arabic", /\p{Script=Arabic}/u],
  ["hangul", /\p{Script=Hangul}/u],
  ["greek", /\p{Script=Greek}/u],
  ["hebrew", /\p{Script=Hebrew}/u],
  [
    "indic",
    /[\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Gujarati}\p{Script=Gurmukhi}\p{Script=Kannada}\p{Script=Malayalam}]/u,
  ],
  ["thai", /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u],
];

const LETTER = /[\p{L}\p{M}\p{N}]/u;

export type TokenEstimator = (text: string) => number;

export function createTokenEstimator(
  charsPerToken: Partial<Record<ScriptGroup, number>> = {},
): TokenEstimator {
  const ratios = { ...DEFAULT_CHARS_PER_TOKEN, ...charsPerToken };
  return (text) => {
    const counts = new Map<ScriptGroup, number>();
    // Spaces and punctuation belong to the script of the last letter before them.
    let current: ScriptGroup = "latin";
    for (const char of text) {
      if (LETTER.test(char)) current = groupOf(char);
      counts.set(current, (counts.get(current) ?? 0) + 1);
    }
    let tokens = 0;
    for (const [group, count] of counts) tokens += count / ratios[group];
    return Math.ceil(tokens);
  };
}

function groupOf(char: string): ScriptGroup {
  for (const [group, pattern] of GROUPS) if (pattern.test(char)) return group;
  return "other";
}
