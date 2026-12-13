import { create } from '@bufbuild/protobuf';
import { durationFromMs } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError } from '@connectrpc/connect';
import {
  type Event,
  type Event_Limits,
  EventSchema,
  StreamError_Reason,
  StreamErrorSchema,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import { presenceTtlMs } from './presenceTtl.js';
import {
  type Connection,
  createStreamRunner,
  type StreamRunnerDeps,
} from './stream.js';
import { createTestClock } from './testing/clock.js';

const SECOND = 1000;

/** Lets the promise chains under way settle: one real macrotask. */
const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const connected = (streamId: string): Event =>
  create(EventSchema, { event: { case: 'connected', value: { streamId } } });

/** Limits with a presence TTL of 3 minutes. */
const slowLimits = (): Event =>
  create(EventSchema, {
    event: {
      case: 'limits',
      value: { presenceTtl: durationFromMs(3 * 60 * SECOND) },
    },
  });

type Attempt =
  | 'fail'
  | 'busy'
  | 'refuse'
  | 'connect-then-drop'
  | 'connect-then-end'
  | 'connect-then-hang'
  | 'connect-limits-then-hang';

/**
 * A runner whose stream opens behave as `script` says, one entry per attempt
 * (the last one repeats). Records when each attempt opened and what it asked.
 */
function setup(
  script: Attempt[],
  blocked = () => false,
  request: StreamRunnerDeps['request'] = (previousStreamId) => ({
    previousStreamId,
  }),
) {
  const clock = createTestClock();
  const opens: {
    atMs: number;
    previousStreamId: string | undefined;
    refusedStreamId: string | undefined;
  }[] = [];
  const connections: Connection[] = [];
  let n = 0;
  // The last Limits, as the engine keeps it.
  let limits: Event_Limits | null = null;
  // What each request was told the API refused to take over.
  const refused: (string | undefined)[] = [];
  const deps: StreamRunnerDeps = {
    clock,
    request: (previousStreamId, refusedStreamId) => {
      refused.push(refusedStreamId);
      return request(previousStreamId, refusedStreamId);
    },
    async *open(req, signal) {
      const attempt = script[Math.min(n, script.length - 1)];
      n++;
      opens.push({
        atMs: clock.now(),
        previousStreamId: req.previousStreamId,
        refusedStreamId: refused.at(-1),
      });
      if (attempt === 'fail') throw new ConnectError('down', Code.Unavailable);
      if (attempt === 'busy') {
        throw new ConnectError('busy', Code.ResourceExhausted, undefined, [
          {
            desc: StreamErrorSchema,
            value: { reason: StreamError_Reason.STREAM_LIMIT },
          },
        ]);
      }
      if (attempt === 'refuse') {
        throw new ConnectError('too many', Code.InvalidArgument);
      }
      yield connected(`s${n}`);
      if (attempt === 'connect-then-end') return;
      if (attempt === 'connect-limits-then-hang') yield slowLimits();
      if (attempt === 'connect-then-drop') {
        throw new ConnectError('dropped', Code.Unavailable);
      }
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      );
      throw new ConnectError('cancelled', Code.Canceled);
    },
    onEvent: (e) => {
      if (e.event.case === 'limits') limits = e.event.value;
    },
    onConnection: (c) => connections.push(c),
    blocked,
    silenceMs: () => presenceTtlMs(limits),
  };
  const runner = createStreamRunner(deps);
  return { clock, opens, connections, runner, limits: () => limits };
}

describe('the stream runner', () => {
  test('backs off 1, 2, 4, 8, 16, then 30 seconds between failed attempts', async () => {
    const { clock, opens, runner } = setup(['fail']);
    await runner.start();
    await clock.advance(91 * SECOND);
    expect(opens.map((o) => o.atMs / SECOND)).toEqual([
      0, 1, 3, 7, 15, 31, 61, 91,
    ]);
    runner.stop();
  });

  test('reconnects at once after a stream that connected, and backs off only after failed attempts', async () => {
    const { clock, opens, connections, runner } = setup([
      'fail',
      'fail',
      'connect-then-drop',
      'fail',
    ]);
    await runner.start();
    await clock.advance(10 * SECOND);
    // 0 fails, 1 fails, 3 connects and drops: again at once, at 3, which
    // fails, then 1 s, 2 s and 4 s again.
    expect(opens.map((o) => o.atMs / SECOND)).toEqual([0, 1, 3, 3, 4, 6, 10]);
    expect(connections.slice(0, 4)).toEqual([
      'connecting',
      'reconnecting',
      'open',
      'reconnecting',
    ]);
    runner.stop();
  });

  test('a stream the API ends cleanly is opened again at once, each time', async () => {
    const { clock, opens, runner } = setup([
      'connect-then-end',
      'connect-then-end',
      'connect-then-hang',
    ]);
    await runner.start();
    await vi.waitFor(() => expect(opens).toHaveLength(3));
    expect(opens.map((o) => o.atMs)).toEqual([0, 0, 0]);
    expect(opens.map((o) => o.previousStreamId)).toEqual([
      undefined,
      's1',
      's2',
    ]);
    await clock.advance(10 * SECOND);
    expect(opens).toHaveLength(3);
    runner.stop();
  });

  test('too many streams on this IP: busy, backing off, then open', async () => {
    const { clock, opens, connections, runner } = setup([
      'busy',
      'busy',
      'busy',
      'connect-then-hang',
    ]);
    await runner.start();
    expect(connections).toEqual(['connecting', 'busy']);
    await clock.advance(3 * SECOND);
    expect(connections).toEqual(['connecting', 'busy']);
    await clock.advance(4 * SECOND);
    expect(opens.map((o) => o.atMs / SECOND)).toEqual([0, 1, 3, 7]);
    expect(connections).toEqual(['connecting', 'busy', 'open']);
    runner.stop();
  });

  test('a reconnect the API refuses goes fresh, and the request names the stream it gave up', async () => {
    const { clock, opens, runner } = setup([
      'connect-then-drop',
      'refuse',
      'connect-then-hang',
    ]);
    await runner.start();
    await vi.waitFor(() => expect(opens).toHaveLength(2));
    await clock.advance(SECOND);
    expect(opens).toEqual([
      { atMs: 0, previousStreamId: undefined, refusedStreamId: undefined },
      { atMs: 0, previousStreamId: 's1', refusedStreamId: undefined },
      { atMs: SECOND, previousStreamId: undefined, refusedStreamId: 's1' },
    ]);
    runner.stop();
  });

  test('a paced reopen during a back-off waits it out, then opens a fresh stream', async () => {
    const { clock, opens, runner } = setup([
      'connect-then-drop',
      'fail',
      'connect-then-hang',
    ]);
    await runner.start();
    // s1 dropped; the reconnect at once failed: a 1 s back-off runs.
    await vi.waitFor(() => expect(opens).toHaveLength(2));
    runner.reopen(true, { paced: true });
    // Whatever the reopen started has gone by then.
    await settled();
    await clock.advance(SECOND - 1);
    await settled();
    expect(opens).toHaveLength(2);
    await clock.advance(1);
    await vi.waitFor(() => expect(opens).toHaveLength(3));
    expect(opens[2]).toMatchObject({
      atMs: SECOND,
      previousStreamId: undefined,
    });
    runner.stop();
  });

  test('a paced reopen of a stream that connected opens a fresh one at once', async () => {
    const { opens, runner } = setup(['connect-then-hang']);
    await runner.start();
    runner.reopen(true, { paced: true });
    await vi.waitFor(() => expect(opens).toHaveLength(2));
    expect(opens[1]).toMatchObject({ atMs: 0, previousStreamId: undefined });
    runner.stop();
  });

  test('names the last connected stream when it reconnects', async () => {
    const { clock, opens, runner } = setup(['connect-then-drop', 'fail']);
    await runner.start();
    await vi.waitFor(() => expect(opens).toHaveLength(2));
    await clock.advance(SECOND);
    expect(opens.map((o) => o.previousStreamId)).toEqual([
      undefined,
      's1',
      's1',
    ]);
    runner.stop();
  });

  test('opens a reconnect only once its request is ready, and stop ends the wait', async () => {
    let ready = () => {};
    const { clock, opens, connections, runner } = setup(
      ['connect-then-drop', 'connect-then-drop', 'connect-then-hang'],
      () => false,
      (previousStreamId) =>
        previousStreamId === undefined
          ? {}
          : new Promise((resolve) => {
              ready = () => resolve({ previousStreamId });
            }),
    );
    await runner.start();
    await vi.waitFor(() => expect(connections.at(-1)).toBe('reconnecting'));
    await clock.advance(5 * SECOND);
    expect(opens).toHaveLength(1);
    ready();
    await vi.waitFor(() => expect(opens).toHaveLength(2));
    expect(opens[1]).toEqual({ atMs: 5 * SECOND, previousStreamId: 's1' });
    // The next reconnect waits too, and a stop then ends it for good.
    await vi.waitFor(() => expect(connections.at(-1)).toBe('reconnecting'));
    await clock.advance(1 * SECOND);
    runner.stop();
    ready();
    await clock.advance(5 * 60 * SECOND);
    expect(opens).toHaveLength(2);
    expect(connections.at(-1)).toBe('stopped');
  });

  test('reopens a stream that is silent for 60 seconds, at once', async () => {
    const { clock, opens, runner } = setup(['connect-then-hang']);
    await runner.start();
    await clock.advance(60 * SECOND - 1);
    expect(opens).toHaveLength(1);
    await clock.advance(1);
    await vi.waitFor(() => expect(opens).toHaveLength(2));
    expect(opens.map((o) => o.atMs / SECOND)).toEqual([0, 60]);
    runner.stop();
  });

  test('reopens a stream silent for the presence TTL Limits carries, from the event on', async () => {
    const { clock, opens, runner, limits } = setup([
      'connect-limits-then-hang',
    ]);
    await runner.start();
    await vi.waitFor(() => expect(limits()).not.toBeNull());
    // Not at 60 seconds: Limits said 3 minutes.
    await clock.advance(3 * 60 * SECOND - 1);
    expect(opens).toHaveLength(1);
    await clock.advance(1);
    await vi.waitFor(() => expect(opens).toHaveLength(2));
    expect(opens.map((o) => o.atMs / SECOND)).toEqual([0, 180]);
    runner.stop();
  });

  test('stops for good once blocked', async () => {
    let blocked = false;
    const { clock, opens, connections, runner } = setup(
      ['connect-then-drop'],
      () => blocked,
    );
    await runner.start();
    blocked = true;
    await clock.advance(5 * 60 * SECOND);
    expect(opens).toHaveLength(1);
    expect(connections.at(-1)).toBe('stopped');
  });

  test('stop ends the stream and every timer', async () => {
    const { clock, opens, connections, runner } = setup(['connect-then-hang']);
    await runner.start();
    runner.stop();
    await vi.waitFor(() => expect(connections.at(-1)).toBe('stopped'));
    await clock.advance(5 * 60 * SECOND);
    expect(opens).toHaveLength(1);
  });
});
