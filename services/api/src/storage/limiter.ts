/** Runs each task, at most `max` at the same time; the rest wait their turn. */
export function limiter(
  max: number,
): <T>(task: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (task) => {
    if (running >= max) {
      // The task that ends hands its place over, so `running` stays as it is.
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else {
      running++;
    }
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next === undefined) {
        running--;
      } else {
        next();
      }
    }
  };
}

/** Calls to a storage service at once, for work that makes one per blob or per URL. */
export const STORAGE_CALLS_AT_ONCE = 20;

/**
 * How long a call to a storage service waits for an answer (ms). Neither
 * service's library ends a call by itself, and one that's never answered would
 * hold up the blob sweep for good. Joining a large upload can take minutes.
 */
export const STORAGE_CALL_TIMEOUT = 10 * 60_000;
