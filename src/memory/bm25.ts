/** A small in-memory BM25 index. Pure TypeScript, no dependencies. */
import type { Tokenizer } from "./tokenize.ts";

export interface Bm25Options {
  /** Term-frequency saturation. */
  k1?: number;
  /** Length normalization: 0 = none, 1 = full. */
  b?: number;
}

export interface Bm25Hit<T> {
  item: T;
  score: number;
}

interface Doc<T> {
  item: T;
  terms: Map<string, number>;
  length: number;
}

export class Bm25Index<T> {
  readonly #tokenize: Tokenizer;
  readonly #k1: number;
  readonly #b: number;
  readonly #docs: Doc<T>[] = [];
  /** In how many documents each term appears. */
  readonly #df = new Map<string, number>();
  #totalLength = 0;

  constructor(tokenize: Tokenizer, options: Bm25Options = {}) {
    this.#tokenize = tokenize;
    this.#k1 = options.k1 ?? 1.2;
    this.#b = options.b ?? 0.75;
  }

  get size(): number {
    return this.#docs.length;
  }

  add(item: T, text: string): void {
    const terms = new Map<string, number>();
    const tokens = this.#tokenize(text);
    for (const token of tokens) terms.set(token, (terms.get(token) ?? 0) + 1);
    for (const term of terms.keys()) this.#df.set(term, (this.#df.get(term) ?? 0) + 1);
    this.#docs.push({ item, terms, length: tokens.length });
    this.#totalLength += tokens.length;
  }

  /** The best matches for `query`, best first. Items that match nothing are left out. */
  search(query: string, limit: number, keep: (item: T) => boolean = () => true): Bm25Hit<T>[] {
    if (limit <= 0 || this.#docs.length === 0) return [];
    const terms = [...new Set(this.#tokenize(query))];
    const n = this.#docs.length;
    const average = this.#totalLength / n || 1;
    const idf = new Map<string, number>();
    for (const term of terms) {
      const df = this.#df.get(term) ?? 0;
      if (df > 0) idf.set(term, Math.log(1 + (n - df + 0.5) / (df + 0.5)));
    }
    if (idf.size === 0) return [];

    const hits: Bm25Hit<T>[] = [];
    for (const doc of this.#docs) {
      if (!keep(doc.item)) continue;
      let score = 0;
      for (const [term, weight] of idf) {
        const tf = doc.terms.get(term);
        if (tf === undefined) continue;
        const norm = 1 - this.#b + (this.#b * doc.length) / average;
        score += (weight * (tf * (this.#k1 + 1))) / (tf + this.#k1 * norm);
      }
      if (score > 0) hits.push({ item: doc.item, score });
    }
    // Stable: equal scores keep insertion order.
    return hits.sort((a, b) => b.score - a.score).slice(0, limit);
  }
}
