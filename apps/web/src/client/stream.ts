import type { MessageInitShape } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { RECONNECT_BACKOFF } from '@clipboard/config';
import {
  type Event,
  StreamError_Reason,
  StreamErrorSchema,
  type SubscribeRequestSchema,
} from '@clipboard/proto-gen';
import type { Clock } from './clock';
import type { EngineState } from './types';

/*
 * The tab's one live stream (docs/clipboards.md, "One stream per tab" and
 * "Reconnecting"): opens it, and reopens it when it ends or goes silent. A
 * stream that stayed open at least one heartbeat interval is reopened at
 * once ("The tab reconnects at once"); an attempt that fails, or a stream
 * that ends sooner, backs off, by RECONNECT_BACKOFF, so an API that ends
 * every stream at once isn't asked again in a loop.
 *
 * Too many streams on this IP (resource_exhausted with StreamError
 * REASON_STREAM_LIMIT) is a failed attempt like any other, backed off and
 * tried again, but the connection shows `busy` meanwhile, so the UI says the
 * network is busy (docs/devices.md, "Errors the client acts on").
 *
 * A reconnect the API refuses as invalid_argument (it names more clipboards
 * than the caller's tier allows now, say after a login ended) would be refused
 * the same way forever, so the next attempt is a fresh stream instead: no
 * previous stream, no clipboards. Its request learns which stream was given
 * up, so the tab can leave the clipboards that stream held.
 *
 * `reopen` ends the stream and opens the next one at once, with no back-off:
 * after a login (the same stream, now with the token) or a logout (a fresh
 * stream for a new device). A `paced` reopen (a new identity after a
 * refusal, a check after a bare not_found) is taken like the stream ending:
 * at once after a stream open a heartbeat interval, else after the next
 * RECONNECT_BACKOFF step, and it doesn't cut a back-off under way short.
 */

export type Connection = EngineState['connection'];

type SubscribeInit = MessageInitShape<typeof SubscribeRequestSchema>;

export interface StreamRunnerDeps {
  clock: Clock;
  /**
   * What to subscribe with. `previousStreamId` is the last stream that
   * connected, undefined on the first attempt and for a fresh stream.
   * `refusedStreamId`, on the fresh stream after a refused reconnect, is the
   * stream the API wouldn't let it take over. It may take a while: the
   * stream opens once it resolves.
   */
  request(
    previousStreamId: string | undefined,
    refusedStreamId: string | undefined,
  ): SubscribeInit | Promise<SubscribeInit>;
  /** Opens a stream; aborting `signal` must end its iteration. */
  open(req: SubscribeInit, signal: AbortSignal): AsyncIterable<Event>;
  /** Every event, in order. `streamId` is already the new one on `connected`. */
  onEvent(e: Event): void;
  /** Called on every change of the connection state. */
  onConnection(c: Connection): void;
  /** Once true, the runner stops and never reconnects. */
  blocked(): boolean;
  /**
   * A stream that sends nothing at all for this long is taken as dead and
   * reopened: the presence TTL (presenceTtl.ts), as the API sends a heartbeat
   * after a third of it. Read again after every event, so a Limits event's
   * value counts from the silence right after it.
   */
  silenceMs(): number;
  /**
   * The heartbeat interval: a stream that stayed open this long is reopened
   * at once when it ends. Read when the stream ends.
   */
  heartbeatMs(): number;
}

export interface StreamRunner {
  /**
   * Starts the loop. Resolves once the first attempt has connected, or has
   * failed and its retry is scheduled, or the runner has stopped.
   */
  start(): Promise<void>;
  /** Ends the stream and every timer for good. */
  stop(): void;
  /**
   * Ends the stream and opens the next at once: taking this one over, or,
   * `fresh`, a new one that names no previous stream. With `paced`, as
   * when the stream ends: a stream younger than a heartbeat interval waits
   * the next back-off step, and a back-off under way runs out first.
   */
  reopen(fresh: boolean, opts?: { paced?: boolean }): void;
  /** The ID of the last stream that connected. */
  readonly streamId: string | undefined;
}

export function createStreamRunner(deps: StreamRunnerDeps): StreamRunner {
  const { clock } = deps;
  let started: Promise<void> | undefined;
  let stopped = false;
  let streamId: string | undefined;
  let connection: Connection | undefined;
  let current: AbortController | undefined;
  let watchdog: number | undefined;
  // Ends a back-off wait early, when the runner stops or reopens.
  let wake: (() => void) | undefined;
  // A reopen asked for: the next attempt goes at once (fresh: with no
  // previous stream), or, paced, as when the stream ends.
  let reopening: { fresh: boolean; paced: boolean } | undefined;
  // The stream whose takeover the API refused, until the next request.
  let refused: string | undefined;

  function report(c: Connection) {
    if (c === connection) {
      return;
    }
    connection = c;
    deps.onConnection(c);
  }

  function disarm() {
    if (watchdog !== undefined) {
      clock.clearTimeout(watchdog);
    }
    watchdog = undefined;
  }

  function arm(abort: AbortController) {
    disarm();
    watchdog = clock.setTimeout(() => abort.abort(), deps.silenceMs());
  }

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const id = clock.setTimeout(() => {
        wake = undefined;
        resolve();
      }, ms);
      wake = () => {
        clock.clearTimeout(id);
        wake = undefined;
        resolve();
      };
    });
  }

  /**
   * One stream, from opening to its end. Resolves whether it stayed open a
   * heartbeat interval, and whether the API refused it for too many streams
   * on this IP.
   */
  async function attempt(
    settle: () => void,
  ): Promise<{ lasted: boolean; busy: boolean }> {
    const abort = new AbortController();
    current = abort;
    let connected = false;
    let openedAt = 0;
    let busy = false;
    const lasted = () =>
      connected && clock.now() - openedAt >= deps.heartbeatMs();
    if (reopening?.fresh) {
      streamId = undefined;
    }
    reopening = undefined;
    const previous = streamId;
    const gaveUp = refused;
    refused = undefined;
    try {
      const req = await deps.request(previous, gaveUp);
      // Stopped while the request was being made.
      if (abort.signal.aborted) {
        return { lasted: false, busy };
      }
      arm(abort);
      for await (const e of deps.open(req, abort.signal)) {
        if (stopped) {
          break;
        }
        if (e.event.case === 'connected') {
          connected = true;
          openedAt = clock.now();
          streamId = e.event.value.streamId;
        }
        deps.onEvent(e);
        // After the event is taken, so a Limits event's presence TTL already
        // counts for the silence that follows it.
        arm(abort);
        if (e.event.case === 'connected') {
          report('open');
          settle();
        }
      }
    } catch (err) {
      // A drop, an abort or a refusal: all end the stream the same way. The
      // access interceptor has already marked the gate for an AccessError.
      // A refused reconnect goes fresh next time.
      const e = ConnectError.from(err);
      if (
        !connected &&
        previous !== undefined &&
        e.code === Code.InvalidArgument
      ) {
        streamId = undefined;
        refused = previous;
      }
      busy =
        e.code === Code.ResourceExhausted &&
        e.findDetails(StreamErrorSchema)[0]?.reason ===
          StreamError_Reason.STREAM_LIMIT;
    } finally {
      disarm();
      current = undefined;
    }
    return { lasted: lasted(), busy };
  }

  async function loop(settle: () => void) {
    let failures = 0;
    while (!stopped && !deps.blocked()) {
      const { lasted, busy } = await attempt(settle);
      if (stopped || deps.blocked()) {
        break;
      }
      report(busy ? 'busy' : 'reconnecting');
      // Reopened, or a stream that stayed open a heartbeat interval ended:
      // the next stream goes at once, and the back-off starts again. A
      // paced reopen of a younger stream waits its step like any retry.
      if ((reopening !== undefined && !reopening.paced) || lasted) {
        failures = 0;
        continue;
      }
      // RECONNECT_BACKOFF by failed attempts in a row, the last step
      // repeating.
      const last = RECONNECT_BACKOFF.length - 1;
      const wait = sleep(RECONNECT_BACKOFF[Math.min(failures, last)] ?? 0);
      // A first attempt that failed settles here, with its retry scheduled.
      settle();
      await wait;
      failures++;
    }
    stopped = true;
    report('stopped');
    settle();
  }

  return {
    get streamId() {
      return streamId;
    },
    start() {
      started ??= new Promise<void>((resolve) => {
        report('connecting');
        void loop(resolve);
      });
      return started;
    },
    stop() {
      stopped = true;
      current?.abort();
      wake?.();
      disarm();
      report('stopped');
    },
    reopen(fresh, opts = {}) {
      if (stopped) {
        return;
      }
      const paced = opts.paced === true;
      reopening = {
        fresh: fresh || reopening?.fresh === true,
        // Paced only if every reopen asked for is.
        paced: paced && (reopening?.paced ?? true),
      };
      current?.abort();
      if (!paced) {
        wake?.();
      }
    },
  };
}
