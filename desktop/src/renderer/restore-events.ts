/** Subscribe before reading a snapshot; reconcile events that arrive while IPC is in flight. */
export function restoreEvents<T extends { sequence?: number }>(
  source: { onEvent(listener: (event: T) => void): () => void; snapshot(): Promise<T[]> },
  receive: (event: T) => void,
  onError: (error: unknown) => void,
): () => void {
  let pending: T[] | null = [];
  let disposed = false;
  let sequence = 0;
  const deliver = (event: T) => {
    if (disposed || (event.sequence !== undefined && event.sequence <= sequence)) return;
    sequence = event.sequence ?? sequence;
    receive(event);
  };
  const stop = source.onEvent((event) => (pending ? pending.push(event) : deliver(event)));
  void source
    .snapshot()
    .then((events) => {
      if (disposed) return;
      for (const event of [...events, ...(pending ?? [])]) deliver(event);
      pending = null;
    })
    .catch((error: unknown) => {
      if (disposed) return;
      for (const event of pending ?? []) deliver(event);
      pending = null;
      onError(error);
    });
  return () => {
    disposed = true;
    stop();
  };
}
