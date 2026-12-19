import { ConnectError } from '@connectrpc/connect';
import { AccessError_Reason, AccessErrorSchema } from '@clipboard/proto-gen';

/**
 * Whether the API has refused this network. Once `REASON_IP_BLOCKED` is seen,
 * the engine stops calling the API altogether, the stream's reconnects
 * included.
 *
 * The block lasts as long as the page: a reload is the retry.
 */
export interface AccessGate {
  readonly blocked: boolean;
  /** Blocks the gate and tells the listeners. Does nothing when already blocked. */
  markBlocked(): void;
  /**
   * Calls `fn` once, when the gate becomes blocked. A listener added after
   * that is not called: read `blocked` when you subscribe. Returns the
   * unsubscribe function. A listener must not throw.
   */
  onBlocked(fn: () => void): () => void;
}

export function createAccessGate(): AccessGate {
  let blocked = false;
  const listeners = new Set<() => void>();
  return {
    get blocked() {
      return blocked;
    },
    markBlocked() {
      if (blocked) {
        return;
      }
      // Set first, so a listener already reads the gate as blocked.
      blocked = true;
      // A copy, so a listener that unsubscribes does not skip the next one.
      for (const fn of [...listeners]) {
        fn();
      }
      listeners.clear();
    },
    onBlocked(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}

/**
 * The reason of the `AccessError` detail of `err`, or undefined when `err` is
 * not a ConnectError or carries no such detail.
 */
export function accessReasonOf(err: unknown): AccessError_Reason | undefined {
  if (!(err instanceof ConnectError)) {
    return undefined;
  }
  return err.findDetails(AccessErrorSchema)[0]?.reason;
}
