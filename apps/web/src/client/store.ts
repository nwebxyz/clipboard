/**
 * Holds one immutable state and tells subscribers when it is replaced. A
 * change is a new object: `update` never edits the old one, so a subscriber
 * can compare references (React's `useSyncExternalStore` does).
 */
export interface Store<S> {
  get(): S;
  /**
   * Replaces the state with `fn`'s result, then calls every subscriber once.
   * Returning the same object changes nothing and calls nobody.
   */
  update(fn: (s: S) => S): void;
  /** Calls `fn` after each change. Returns the unsubscribe function. */
  subscribe(fn: () => void): () => void;
}

export function createStore<S>(initial: S): Store<S> {
  let state = initial;
  const subscribers = new Set<() => void>();
  return {
    get: () => state,
    update(fn) {
      const next = fn(state);
      if (next === state) {
        return;
      }
      state = next;
      // A copy, so a subscriber that unsubscribes does not skip the next one.
      for (const s of [...subscribers]) {
        s();
      }
    },
    subscribe(fn) {
      subscribers.add(fn);
      return () => {
        subscribers.delete(fn);
      };
    },
  };
}
