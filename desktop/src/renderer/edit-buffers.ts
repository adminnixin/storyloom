/** Per-document buffers survive navigation and preserve input typed during an async save. */
export interface EditBuffer {
  text: string;
  saved: string;
  version: string | null;
  saving: boolean;
}

export class EditBuffers {
  readonly #documents = new Map<string, EditBuffer>();

  open(key: string, text: string, version: string | null, discard = false): void {
    const previous = this.#documents.get(key);
    if (previous && (previous.saving || (!discard && previous.text !== previous.saved))) return;
    this.#documents.set(key, { text, saved: text, version, saving: false });
  }

  get(key: string): EditBuffer | undefined {
    return this.#documents.get(key);
  }

  edit(key: string, text: string): void {
    const current = this.#documents.get(key);
    if (current) this.#documents.set(key, { ...current, text });
  }

  beginSave(key: string): EditBuffer | undefined {
    const current = this.#documents.get(key);
    if (!current || current.saving || current.text === current.saved) return undefined;
    this.#documents.set(key, { ...current, saving: true });
    return { ...current };
  }

  finishSave(key: string, sent: EditBuffer, version?: string): void {
    const current = this.#documents.get(key);
    if (!current) return;
    this.#documents.set(key, {
      ...current,
      saving: false,
      ...(version === undefined ? {} : { saved: sent.text, version }),
    });
  }

  get dirty(): boolean {
    return [...this.#documents.values()].some((doc) => doc.saving || doc.text !== doc.saved);
  }
}
