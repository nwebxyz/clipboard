import { Code, ConnectError } from '@connectrpc/connect';
import { RECONNECT_BACKOFF } from '@clipboard/config';
import type { Clock } from '../clock';
import type { StreamReady } from '../ready';
import { timedOut } from '../transport';

/*
 * Calls that ride out dropped connections (docs/items.md, "A dropped
 * connection doesn't fail anything"): an upload's parts, GetUploadUrls,
 * progress and CompleteItem, and a download, which starts again from the
 * first byte (download.ts). A call that got no answer, or found the stream
 * away, goes again after the next RECONNECT_BACKOFF step, once the stream is
 * open again, for as long as it takes. The steps count drops in a row: a try
 * that got somewhere (a download that received bytes) starts them again.
 * Such a drop isn't counted:
 * PART_RETRIES and COMPLETE_ITEM_RETRIES count only error answers from
 * storage or the API. It stops when the call's signal aborts (the item ended,
 * the user cancelled) or the stream is gone for good (the engine stopped, or
 * the API blocked it).
 */

/** Answers that, once the stream they named is gone, mean only that. */
const STREAM_GONE = new Set([Code.NotFound, Code.Unavailable]);

export interface DropDeps {
  clock: Clock;
  ready: StreamReady;
}

/**
 * No answer came: the fetch under the call failed, or the call got none
 * within CALL_WAIT (transport.ts). Storage's `fetch` rejects with a
 * TypeError; connect-web keeps it as the ConnectError's cause.
 */
export function noAnswer(err: unknown): boolean {
  if (timedOut(err)) {
    return true;
  }
  const cause = err instanceof ConnectError ? err.cause : err;
  return cause instanceof TypeError;
}

/** Whether `err` was a dropped connection, for a call that named `streamId`. */
function dropped(
  ready: StreamReady,
  err: unknown,
  streamId: string | undefined,
): boolean {
  if (ready.gone()) {
    return false;
  }
  // The stream was away for longer than a call waits for it.
  if (streamId === undefined) {
    return true;
  }
  if (noAnswer(err)) {
    return true;
  }
  // The stream it named dropped meanwhile: not_found was about the stream,
  // not the item, and unavailable about the connection.
  const { code } = ConnectError.from(err);
  return STREAM_GONE.has(code) && !ready.isOpen(streamId);
}

function backoff(clock: Clock, drops: number, signal: AbortSignal) {
  const last = RECONNECT_BACKOFF.length - 1;
  const ms = RECONNECT_BACKOFF[Math.min(drops, last)] ?? 0;
  return new Promise<void>((resolve, reject) => {
    const stop = () => {
      clock.clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = clock.setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });
}

/**
 * `call`'s answer, with the open stream's ID, however many dropped
 * connections it takes. `call` tells `progressed` once its try got
 * somewhere. Rejects with the first error answer, when `signal` aborts, or
 * once the stream is gone for good.
 */
export async function rideOut<T>(
  deps: DropDeps,
  signal: AbortSignal,
  call: (streamId: string, progressed: () => void) => Promise<T>,
): Promise<T> {
  let drops = 0;
  for (;;) {
    signal.throwIfAborted();
    let streamId: string | undefined;
    let progressed = false;
    try {
      streamId = await deps.ready.streamId();
      return await call(streamId, () => {
        progressed = true;
      });
    } catch (err) {
      signal.throwIfAborted();
      if (!dropped(deps.ready, err, streamId)) {
        throw err;
      }
    }
    if (progressed) {
      drops = 0;
    }
    await backoff(deps.clock, drops, signal);
    drops++;
  }
}
