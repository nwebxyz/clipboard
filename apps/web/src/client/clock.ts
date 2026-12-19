/**
 * Time and timers, taken as a dependency so tests can move time by hand (see
 * `testing/clock.ts`). Timer IDs are numbers whatever the platform returns.
 */
export interface Clock {
  /** Milliseconds since the epoch. */
  now(): number;
  setTimeout(fn: () => void, ms: number): number;
  /** Does nothing for an ID that has fired, been cleared or never existed. */
  clearTimeout(id: number): void;
}

/**
 * The platform's timers. `setTimeout` returns a number in browsers and an
 * object in node, so the handle is kept here, under a number of our own.
 */
function createRealClock(): Clock {
  const handles = new Map<number, ReturnType<typeof globalThis.setTimeout>>();
  let nextId = 1;
  return {
    now: () => Date.now(),
    setTimeout(fn, ms) {
      const id = nextId++;
      handles.set(
        id,
        globalThis.setTimeout(() => {
          handles.delete(id);
          fn();
        }, ms),
      );
      return id;
    },
    clearTimeout(id) {
      const handle = handles.get(id);
      if (handle === undefined) {
        return;
      }
      handles.delete(id);
      globalThis.clearTimeout(handle);
    },
  };
}

export const realClock: Clock = createRealClock();
