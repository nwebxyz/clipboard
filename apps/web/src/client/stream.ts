import type { MessageInitShape } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import type { Event, SubscribeRequestSchema } from '@clipboard/proto-gen';
import type { Clock } from './clock.js';
import type { EngineState } from './types.js';

/*
 * The tab's one live stream (docs/clipboards.md, "One stream per tab" and
 * "Reconnecting"): opens it, reopens it when it ends or goes silent, and backs
 * off while the API can't be reached.
 *
 * A reconnect the API refuses as invalid_argument (it names more clipboards
 * than the caller's tier allows now, say after a login ended) would be refused
 * the same way forever, so the next attempt is a fresh stream instead: no
 * previous stream, no clipboards.
 *
 * `reopen` ends the stream and opens the next one at once, with no back-off:
 * after a login (the same stream, now with the token) or a logout (a fresh
 * stream for a new device).
 */

/**
 * The wait before each reconnect, by how many attempts in a row have failed;
 * the last one repeats. A stream that connected starts the ladder again.
 */
export const RECONNECT_BACKOFF_MS = [
  1_000, 2_000, 4_000, 8_000, 16_000, 30_000,
] as const;

/**
 * How long a call that names the stream waits for it to be open (a reconnect
 * in progress) before it fails with Unavailable. See ready.ts.
 */
export const OPEN_WAIT_MS = 10_000;

export type Connection = EngineState['connection'];

type SubscribeInit = MessageInitShape<typeof SubscribeRequestSchema>;

export interface StreamRunnerDeps {
  clock: Clock;
  /**
   * What to subscribe with. `previousStreamId` is the last stream that
   * connected, undefined on the first attempt and for a fresh stream. It may
   * take a while: the stream opens once it resolves.
   */
  request(
    previousStreamId: string | undefined,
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
   * `fresh`, a new one that names no previous stream.
   */
  reopen(fresh: boolean): void;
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
  // previous stream).
  let reopening: { fresh: boolean } | undefined;

  function report(c: Connection) {
    if (c === connection) return;
    connection = c;
    deps.onConnection(c);
  }

  function disarm() {
    if (watchdog !== undefined) clock.clearTimeout(watchdog);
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

  /** One stream, from opening to its end. Resolves whether it connected. */
  async function attempt(settle: () => void): Promise<boolean> {
    const abort = new AbortController();
    current = abort;
    let connected = false;
    if (reopening?.fresh) streamId = undefined;
    reopening = undefined;
    const previous = streamId;
    try {
      const req = await deps.request(previous);
      // Stopped while the request was being made.
      if (abort.signal.aborted) return false;
      arm(abort);
      for await (const e of deps.open(req, abort.signal)) {
        if (stopped) break;
        if (e.event.case === 'connected') {
          connected = true;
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
      const refused = ConnectError.from(err).code === Code.InvalidArgument;
      if (!connected && previous !== undefined && refused) streamId = undefined;
    } finally {
      disarm();
      current = undefined;
    }
    return connected;
  }

  async function loop(settle: () => void) {
    let failures = 0;
    while (!stopped && !deps.blocked()) {
      if (await attempt(settle)) failures = 0;
      if (stopped || deps.blocked()) break;
      report('reconnecting');
      // Reopened: the next stream goes at once.
      if (reopening !== undefined) {
        failures = 0;
        continue;
      }
      const last = RECONNECT_BACKOFF_MS.length - 1;
      const wait = sleep(RECONNECT_BACKOFF_MS[Math.min(failures, last)] ?? 0);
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
    reopen(fresh) {
      if (stopped) return;
      reopening = { fresh: fresh || reopening?.fresh === true };
      current?.abort();
      wake?.();
    },
  };
}
