/** Bounded, main-process-owned history for restoring a renderer after reload. */
export class EventHistory<T extends { sequence?: number }> {
  #sequence = 0;
  #events: T[] = [];

  clear(): void {
    this.#events = [];
  }

  push(event: T): T {
    const numbered = { ...event, sequence: ++this.#sequence };
    this.#events.push(numbered);
    this.#events = this.#events.slice(-200);
    return numbered;
  }

  snapshot(): T[] {
    return structuredClone(this.#events);
  }
}
