import {
  Code,
  ConnectError,
  createClient,
  createRouterTransport,
  type Interceptor,
} from '@connectrpc/connect';
import { CALL_WAIT } from '@clipboard/config';
import {
  PublicDeviceService,
  PublicItemService,
  PublicStreamService,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import { noAnswer } from './items/drops';
import { createTestClock, watchTimers } from './testing/clock';
import { callDeadline } from './transport';

/*
 * The deadline every request/response call gets (transport.ts): one that
 * gets no answer within CALL_WAIT is cancelled and fails as a dropped
 * connection does. The stream is left alone: it has its own watchdog. So is
 * CompleteItem, whose check of a large item can take longer.
 */

/** Resolves once `signal` aborts. */
function untilAborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
    } else {
      signal.addEventListener('abort', () => resolve(), { once: true });
    }
  });
}

/** How `p` settled so far: pending, or its value or error. */
function watch<T>(p: Promise<T>) {
  const seen: { settled: boolean; value?: T; error?: unknown } = {
    settled: false,
  };
  p.then(
    (value) => Object.assign(seen, { settled: true, value }),
    (error: unknown) => Object.assign(seen, { settled: true, error }),
  );
  return seen;
}

/**
 * UpdatePresence and CompleteItem answer once `answer` is called (or never),
 * and Subscribe sends a heartbeat, then stays open until it's cancelled.
 * `inner` sits between the deadline and the server, like the network.
 */
function setup(inner?: Interceptor) {
  const clock = createTestClock();
  const timers = watchTimers(clock);
  const server: { streamCancelled: boolean; completeSignal?: AbortSignal } = {
    streamCancelled: false,
  };
  // The signal the network under the deadline was given.
  const sent: { signal?: AbortSignal } = {};
  const network: Interceptor = (next) => (req) => {
    sent.signal = req.signal;
    return next(req);
  };
  let answer = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  const transport = createRouterTransport(
    ({ service }) => {
      service(PublicDeviceService, {
        async updatePresence(_req, ctx) {
          await Promise.race([answered, untilAborted(ctx.signal)]);
          return {};
        },
      });
      service(PublicItemService, {
        async completeItem(_req, ctx) {
          server.completeSignal = ctx.signal;
          await Promise.race([answered, untilAborted(ctx.signal)]);
          return {};
        },
      });
      service(PublicStreamService, {
        async *subscribe(_req, ctx) {
          ctx.signal.addEventListener('abort', () => {
            server.streamCancelled = true;
          });
          yield { event: { case: 'heartbeat', value: {} } };
          await untilAborted(ctx.signal);
        },
      });
    },
    {
      transport: {
        interceptors: [
          callDeadline(timers.clock),
          network,
          ...(inner ? [inner] : []),
        ],
      },
    },
  );
  return {
    clock,
    live: timers.live,
    server,
    sent,
    answer,
    device: createClient(PublicDeviceService, transport),
    item: createClient(PublicItemService, transport),
    stream: createClient(PublicStreamService, transport),
  };
}

describe('a request/response call', () => {
  test('with no answer within CALL_WAIT fails as a dropped connection, and is cancelled', async () => {
    const t = setup();
    const call = watch(t.device.updatePresence({}));
    await t.clock.advance(CALL_WAIT - 1);
    expect(call.settled).toBe(false);
    expect(t.sent.signal?.aborted).toBe(false);

    await t.clock.advance(1);
    expect(call.settled).toBe(true);
    const err = ConnectError.from(call.error);
    expect(err.code).toBe(Code.DeadlineExceeded);
    expect(noAnswer(err)).toBe(true);
    // The network was told to give it up, with the same error.
    expect(t.sent.signal?.aborted).toBe(true);
    expect(t.sent.signal?.reason).toBe(call.error);
    expect(t.live.size).toBe(0);
  });

  test('fails on time even when the network under it never settles', async () => {
    // Ignores the call's signal: only the deadline ends it.
    const t = setup(() => () => new Promise(() => {}));
    const call = watch(t.device.updatePresence({}));
    await t.clock.advance(CALL_WAIT);
    expect(call.settled).toBe(true);
    expect(noAnswer(call.error)).toBe(true);
  });

  test('answered in time: its answer, and its timer goes', async () => {
    const t = setup();
    const call = t.device.updatePresence({});
    await t.clock.advance(CALL_WAIT - 1);
    t.answer();
    await expect(call).resolves.toBeDefined();
    expect(t.live.size).toBe(0);
    await t.clock.advance(CALL_WAIT);
    expect(t.sent.signal?.aborted).toBe(false);
  });

  test("the caller's own abort still cancels it, and its timer goes at once", async () => {
    const t = setup();
    const abort = new AbortController();
    const call = t.device.updatePresence({}, { signal: abort.signal });
    await t.clock.advance(1000);
    abort.abort();
    expect(t.live.size).toBe(0);
    const err = await call.then(
      () => undefined,
      (e: unknown) => ConnectError.from(e),
    );
    expect(err?.code).toBe(Code.Canceled);
    expect(noAnswer(err)).toBe(false);
  });

  test('a signal aborted before the call: no timer, cancelled', async () => {
    const t = setup();
    const abort = new AbortController();
    abort.abort();
    const err = await t.device
      .updatePresence({}, { signal: abort.signal })
      .then(
        () => undefined,
        (e: unknown) => ConnectError.from(e),
      );
    expect(err?.code).toBe(Code.Canceled);
    expect(t.live.size).toBe(0);
  });
});

describe('the stream', () => {
  test('stays open past CALL_WAIT: it has no deadline', async () => {
    const t = setup();
    const abort = new AbortController();
    const events = t.stream
      .subscribe({}, { signal: abort.signal })
      [Symbol.asyncIterator]();
    expect((await events.next()).done).toBe(false);
    const next = watch(events.next());
    await t.clock.advance(3 * CALL_WAIT);
    expect(next.settled).toBe(false);
    expect(t.server.streamCancelled).toBe(false);
    expect(t.live.size).toBe(0);
    abort.abort();
  });
});

describe('CompleteItem', () => {
  test('waits past CALL_WAIT for its answer, while another call still times out then', async () => {
    const t = setup();
    const complete = watch(t.item.completeItem({ itemId: 'item-1' }));
    const presence = watch(t.device.updatePresence({}));
    await t.clock.advance(CALL_WAIT);
    // Another request/response call: its deadline as before.
    expect(presence.settled).toBe(true);
    expect(ConnectError.from(presence.error).code).toBe(Code.DeadlineExceeded);
    // CompleteItem: no timer, and never cancelled for taking long.
    await t.clock.advance(2 * CALL_WAIT);
    expect(complete.settled).toBe(false);
    expect(t.server.completeSignal?.aborted).toBe(false);
    expect(t.live.size).toBe(0);
    t.answer();
    await vi.waitFor(() => expect(complete.settled).toBe(true));
    expect(complete.error).toBeUndefined();
  });
});
