/**
 * Search tokens for any language. Words come from Intl.Segmenter (never from splitting on
 * spaces) and are case-folded with the book's locale. Scripts written without spaces also
 * get character bigrams, so a query still matches when the segmenter cut a word differently.
 */

/** Scripts written without spaces between words. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

export type Tokenizer = (text: string) => string[];

export function createTokenizer(language: string): Tokenizer {
  const segmenter = new Intl.Segmenter(language, { granularity: "word" });
  const fold = (word: string): string => {
    try {
      return word.toLocaleLowerCase(language);
    } catch {
      return word.toLocaleLowerCase();
    }
  };

  return (text) => {
    const tokens: string[] = [];
    const run: string[] = [];
    // Bigrams cross the segmenter's word boundaries within one run of unspaced script.
    const flush = () => {
      for (let i = 0; i + 1 < run.length; i++) tokens.push(`${run[i]}${run[i + 1]}`);
      run.length = 0;
    };
    for (const { segment, isWordLike } of segmenter.segment(text.normalize("NFC"))) {
      if (isWordLike !== true) {
        flush();
        continue;
      }
      const word = fold(segment);
      tokens.push(word);
      if (UNSPACED.test(word)) {
        for (const char of word) if (UNSPACED.test(char)) run.push(char);
      } else {
        flush();
      }
    }
    flush();
    return tokens;
  };
}
