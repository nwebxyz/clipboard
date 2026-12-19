import { Code, ConnectError } from '@connectrpc/connect';
import { CREATE_WAIT } from '@clipboard/config';
import { bytesEqual, type ClipboardKeyPair } from '@clipboard/crypto';
import type { Clipboard } from '@clipboard/proto-gen';
import type { Clock } from './clock';

/*
 * The key pairs of clipboards this tab may own but doesn't know yet
 * (docs/clipboards.md, "Starting a clipboard", "A lost response"). A
 * CreateClipboard that failed may still have made the clipboard: then its
 * snapshot comes on the stream, and the tab recognises it by its
 * owner_public_key. So a failed call's key pair stays until a snapshot
 * matches it, the presence TTL passes, or a new stream connects (one that
 * can't bring it, as a reconnect names only the clipboards the tab knows).
 * Calls the server refused outright, and the oldest past the clipboard limit,
 * go at once.
 *
 * A reconnect names every clipboard the tab owns, so it first waits a while
 * for the calls still on their way. Past that wait a call is given up: the
 * stream that could bring its clipboard is gone, and the new one won't name
 * it, so the server wouldn't take this tab for its owner. A create goes out
 * only on an open stream, so none starts while a reconnect waits.
 */

/** Codes after which the server may still have made the clipboard. */
const MAYBE_MADE = new Set([
  Code.Unknown,
  Code.Canceled,
  Code.DeadlineExceeded,
  Code.Aborted,
  Code.Internal,
  Code.Unavailable,
  Code.DataLoss,
]);

export interface PendingCreatesDeps {
  clock: Clock;
  /** How many failed calls to keep: the server can't have made more. */
  max(): number;
  /** How long a failed call's key pair stays: the presence TTL. */
  presenceTtlMs(): number;
}

export interface PendingCreates {
  /**
   * Runs one CreateClipboard with `keyPair`. `own` gets the response before
   * anything else runs, unless the call was given up. Resolves with the
   * clipboard's ID, also when a snapshot brought it and the response failed.
   */
  run(
    keyPair: ClipboardKeyPair,
    call: (signal: AbortSignal) => Promise<Clipboard>,
    own: (res: Clipboard) => void,
  ): Promise<string>;
  /** The key pair a snapshot's owner key matches. It leaves `pending`. */
  adopt(c: Clipboard): ClipboardKeyPair | undefined;
  /** Waits for calls on their way, up to CREATE_WAIT, then gives up on the rest. */
  settle(): Promise<void>;
  /** A new stream connected: no failed call's clipboard can come on it. */
  onConnected(): void;
  /** The engine stops: gives up every call and wait, and ends their timers. */
  stop(): void;
}

interface Entry {
  keyPair: ClipboardKeyPair;
  /** Set when a snapshot brought the clipboard. */
  adoptedId?: string;
  /** The expiry timer, once the call failed. */
  expiry?: number;
}

interface Flight {
  entry: Entry;
  /** Resolves once the call ended and `own` ran. */
  done: Promise<void>;
  giveUp(): void;
}

const lost = () =>
  new ConnectError(
    'The connection dropped while the clipboard was starting.',
    Code.Unavailable,
  );

export function createPendingCreates(deps: PendingCreatesDeps): PendingCreates {
  const { clock } = deps;
  /** Oldest first. */
  const pending = new Set<Entry>();
  const flights = new Set<Flight>();
  /** The settle waits under way: each ends at its timer or at stop. */
  const waits = new Set<{ timer: number; wake(): void }>();

  function drop(entry: Entry) {
    if (entry.expiry !== undefined) {
      clock.clearTimeout(entry.expiry);
    }
    pending.delete(entry);
  }

  function failed(entry: Entry) {
    entry.expiry = clock.setTimeout(() => drop(entry), deps.presenceTtlMs());
    const failures = [...pending].filter((e) => e.expiry !== undefined);
    const over = failures.length - deps.max();
    for (const old of failures.slice(0, Math.max(0, over))) {
      drop(old);
    }
  }

  return {
    async run(keyPair, call, own) {
      const entry: Entry = { keyPair };
      pending.add(entry);
      const abort = new AbortController();
      let givenUp = false;
      let land = () => {};
      const flight: Flight = {
        entry,
        done: new Promise<void>((resolve) => (land = resolve)),
        giveUp() {
          givenUp = true;
          drop(entry);
          abort.abort();
        },
      };
      flights.add(flight);
      try {
        const res = await call(abort.signal);
        if (givenUp && entry.adoptedId === undefined) {
          throw lost();
        }
        drop(entry);
        own(res);
        return res.id;
      } catch (err) {
        if (entry.adoptedId !== undefined) {
          return entry.adoptedId;
        }
        if (pending.has(entry)) {
          const maybeMade = MAYBE_MADE.has(ConnectError.from(err).code);
          if (maybeMade) {
            failed(entry);
          } else {
            drop(entry);
          }
        }
        throw givenUp ? lost() : err;
      } finally {
        flights.delete(flight);
        land();
      }
    },

    adopt(c) {
      for (const entry of pending) {
        if (!bytesEqual(entry.keyPair.publicKey, c.ownerPublicKey)) {
          continue;
        }
        drop(entry);
        entry.adoptedId = c.id;
        return entry.keyPair;
      }
      return undefined;
    },

    async settle() {
      // An adopted one is known already, and named.
      const waiting = [...flights].filter(
        (f) => f.entry.adoptedId === undefined,
      );
      if (waiting.length === 0) {
        return;
      }
      const wait = { timer: 0, wake: () => {} };
      const timeUp = new Promise<void>((resolve) => {
        wait.wake = resolve;
        wait.timer = clock.setTimeout(resolve, CREATE_WAIT);
      });
      waits.add(wait);
      await Promise.race([Promise.all(waiting.map((f) => f.done)), timeUp]);
      waits.delete(wait);
      clock.clearTimeout(wait.timer);
      for (const f of waiting) {
        if (flights.has(f) && f.entry.adoptedId === undefined) {
          f.giveUp();
        }
      }
    },

    onConnected() {
      for (const entry of [...pending]) {
        if (entry.expiry !== undefined) {
          drop(entry);
        }
      }
    },

    stop() {
      for (const f of [...flights]) {
        f.giveUp();
      }
      for (const entry of [...pending]) {
        drop(entry);
      }
      for (const wait of [...waits]) {
        waits.delete(wait);
        clock.clearTimeout(wait.timer);
        wait.wake();
      }
    },
  };
}
