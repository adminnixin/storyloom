import { expect, it } from "vitest";
import { EventHistory } from "../../desktop/src/shared/event-history.ts";
import { restoreEvents } from "../../desktop/src/renderer/restore-events.ts";

it("restores pending requests and reconciles events arriving during the snapshot query once", async () => {
  type Event = { sequence?: number; type: string };
  const history = new EventHistory<Event>();
  history.push({ type: "started" });
  history.push({ type: "gate" });
  let listener: (event: Event) => void = () => undefined;
  let resolve!: (events: Event[]) => void;
  const received: string[] = [];
  const source = {
    onEvent: (fn: typeof listener) => {
      listener = fn;
      return () => {
        listener = () => undefined;
      };
    },
    snapshot: () =>
      new Promise<Event[]>((done) => {
        resolve = done;
      }),
  };
  const stop = restoreEvents(
    source,
    (event) => received.push(event.type),
    () => undefined,
  );
  listener(history.push({ type: "waiting-cleared" }));
  const snapshot = history.snapshot();
  listener(history.push({ type: "edit" }));
  resolve(snapshot);
  await Promise.resolve();
  expect(received).toEqual(["started", "gate", "waiting-cleared", "edit"]);
  listener(history.push({ type: "finished" }));
  expect(received.at(-1)).toBe("finished");
  stop();
  listener(history.push({ type: "late" }));
  expect(received.at(-1)).toBe("finished");
});

it("does not replay into an unmounted component and bounds history", async () => {
  const history = new EventHistory<{ sequence?: number; value: number }>();
  for (let i = 0; i < 250; i++) history.push({ value: i });
  const saved = history.snapshot();
  expect(saved).toHaveLength(200);
  saved[0]!.value = -1;
  expect(history.snapshot()[0]?.value).toBe(50);
  const received: number[] = [];
  const stop = restoreEvents(
    { snapshot: () => Promise.resolve(saved), onEvent: () => () => undefined },
    (event) => received.push(event.value),
    () => undefined,
  );
  stop();
  await Promise.resolve();
  expect(received).toEqual([]);
});
