export type Topic = 'events' | 'snapshots';
type Listener = (p: unknown) => void;

// Survives module re-evaluation in dev so route handlers and stream consumers share one bus.
const g = globalThis as { __rlBus?: Map<Topic, Set<Listener>> };
const listeners = (g.__rlBus ??= new Map<Topic, Set<Listener>>([
  ['events', new Set()],
  ['snapshots', new Set()],
]));

export function publish(topic: Topic, payload: unknown): void {
  for (const fn of [...(listeners.get(topic) ?? [])]) {
    try {
      fn(payload);
    } catch {
      // A failing listener must not affect the others.
    }
  }
}

export function subscribe(topic: Topic, fn: Listener): () => void {
  const set = listeners.get(topic)!;
  set.add(fn);
  return () => {
    set.delete(fn);
  };
}
