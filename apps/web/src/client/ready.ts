import { Code, ConnectError } from '@connectrpc/connect';
import { STREAM_OPEN_WAIT } from '@clipboard/config';
import type { Clock } from './clock';
import type { Connection } from './stream';

/*
 * Every call that names the tab's stream gets its ID from here. While the
 * stream reconnects, the last ID belongs to a dead stream, and the API would
 * answer not_found. So a call waits for the stream to be open, at most
 * STREAM_OPEN_WAIT on the engine's clock, and then goes out with the new ID.
 *
 * Past the wait, or once the engine stops, it fails with a ConnectError whose
 * code is Unavailable ("The connection is not open."), the same error a
 * dropped call gets, so callers handle both one way.
 */

export interface StreamReady {
  /**
   * The open stream's ID: at once, or once a reconnect opens it within
   * STREAM_OPEN_WAIT. Rejects with ConnectError Unavailable past that, or when
   * the engine stops.
   */
  streamId(): Promise<string>;
  /**
   * Whether the stream is gone for good: the engine stopped, or the API
   * stopped it (blocked). Calls then fail rather than wait.
   */
  gone(): boolean;
  /** Whether `id` is the open stream's. */
  isOpen(id: string): boolean;
  /** Told of every change of the connection. */
  onConnection(c: Connection): void;
  /** Fails every wait and ends its timer. */
  stop(): void;
}

export interface StreamReadyDeps {
  clock: Clock;
  connection(): Connection;
  /** The last stream that connected. */
  streamId(): string | undefined;
}

interface Waiter {
  resolve(id: string): void;
  reject(err: unknown): void;
  timer: number;
}

const notOpen = () =>
  new ConnectError('The connection is not open.', Code.Unavailable);

export function createStreamReady(deps: StreamReadyDeps): StreamReady {
  const { clock } = deps;
  const waiters = new Set<Waiter>();
  let stopped = false;

  function settle(fn: (w: Waiter) => void) {
    for (const w of [...waiters]) {
      waiters.delete(w);
      clock.clearTimeout(w.timer);
      fn(w);
    }
  }

  return {
    streamId() {
      const id = deps.streamId();
      if (deps.connection() === 'open' && id !== undefined) {
        return Promise.resolve(id);
      }
      if (stopped || deps.connection() === 'stopped') {
        return Promise.reject(notOpen());
      }
      return new Promise<string>((resolve, reject) => {
        const w: Waiter = { resolve, reject, timer: 0 };
        w.timer = clock.setTimeout(() => {
          waiters.delete(w);
          reject(notOpen());
        }, STREAM_OPEN_WAIT);
        waiters.add(w);
      });
    },

    gone: () => stopped || deps.connection() === 'stopped',

    isOpen: (id) => deps.connection() === 'open' && deps.streamId() === id,

    onConnection(c) {
      const id = deps.streamId();
      if (c === 'open' && id !== undefined) {
        settle((w) => w.resolve(id));
      } else if (c === 'stopped') {
        settle((w) => w.reject(notOpen()));
      }
    },

    stop() {
      stopped = true;
      settle((w) => w.reject(notOpen()));
    },
  };
}
