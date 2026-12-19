import type { Clock } from '../clock';

// Taken now, so a test that installs fake timers later cannot stall `advance`.
const realSetTimeout = globalThis.setTimeout.bind(globalThis);

interface Timer {
  id: number;
  due: number;
  fn: () => void;
}

/** A clock that moves only when `advance` is called. */
export type TestClock = Clock & {
  /**
   * Moves time forward by `ms`, running every timer that falls due, in time
   * order (timers due at the same time in the order they were scheduled).
   * `now()` is the timer's due time while it runs, and one real macrotask
   * passes after each timer so promise chains it started can settle. Timers
   * scheduled meanwhile run too if they fall due within the window. Ends with
   * `now()` at the start plus `ms`.
   */
  advance(ms: number): Promise<void>;
};

export function createTestClock(startMs = 0): TestClock {
  let time = startMs;
  // IDs rise with every call, so they also give the scheduling order.
  let nextId = 1;
  const timers = new Map<number, Timer>();

  /** The timer due first within `end`, the earliest scheduled among ties. */
  function nextDue(end: number): Timer | undefined {
    let first: Timer | undefined;
    for (const timer of timers.values()) {
      if (timer.due > end) {
        continue;
      }
      if (
        first === undefined ||
        timer.due < first.due ||
        (timer.due === first.due && timer.id < first.id)
      ) {
        first = timer;
      }
    }
    return first;
  }

  return {
    now: () => time,
    setTimeout(fn, ms) {
      const id = nextId++;
      // Like a real timer, never due in the past.
      timers.set(id, { id, due: time + Math.max(0, ms), fn });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    async advance(ms) {
      if (!(ms >= 0)) {
        throw new RangeError('Cannot advance time backwards');
      }
      const end = time + ms;
      // Looked up again after every timer: one may clear or add others.
      for (let timer = nextDue(end); timer; timer = nextDue(end)) {
        timers.delete(timer.id);
        time = timer.due;
        timer.fn();
        await new Promise<void>((resolve) => realSetTimeout(resolve, 0));
      }
      time = end;
    },
  };
}

/** A clock that tracks the timers set through it and not yet run or cleared. */
export function watchTimers(clock: TestClock): {
  clock: Clock;
  live: Set<number>;
} {
  const live = new Set<number>();
  return {
    live,
    clock: {
      now: () => clock.now(),
      setTimeout(fn, ms) {
        const id = clock.setTimeout(() => {
          live.delete(id);
          fn();
        }, ms);
        live.add(id);
        return id;
      },
      clearTimeout(id) {
        live.delete(id);
        clock.clearTimeout(id);
      },
    },
  };
}
