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
import { presenceTtlMs } from './presenceTtl';
import {
  type Connection,
  createStreamRunner,
  type StreamRunnerDeps,
} from './stream';
import { createTestClock } from './testing/clock';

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

/** One heartbeat interval at the default presence TTL: a third of it. */
const HEARTBEAT = presenceTtlMs(null) / 3;

type Attempt =
  | 'fail'
  | 'busy'
  | 'refuse'
  | 'connect-then-drop'
  | 'connect-then-end'
  | 'connect-stay-then-drop'
  | 'connect-stay-then-end'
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
      if (attempt === 'fail') {
        throw new ConnectError('down', Code.Unavailable);
      }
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
      if (attempt === 'connect-then-end') {
        return;
      }
      if (attempt?.startsWith('connect-stay-')) {
        // Open for one heartbeat interval, then it ends.
        await new Promise<void>((resolve) => {
          const timer = clock.setTimeout(resolve, presenceTtlMs(limits) / 3);
          signal.addEventListener('abort', () => {
            clock.clearTimeout(timer);
            resolve();
          });
        });
        if (signal.aborted) {
          throw new ConnectError('cancelled', Code.Canceled);
        }
        if (attempt === 'connect-stay-then-end') {
          return;
        }
        throw new ConnectError('dropped', Code.Unavailable);
      }
      if (attempt === 'connect-limits-then-hang') {
        yield slowLimits();
      }
      if (attempt === 'connect-then-drop') {
        throw new ConnectError('dropped', Code.Unavailable);
      }
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      );
      throw new ConnectError('cancelled', Code.Canceled);
    },
    onEvent: (e) => {
      if (e.event.case === 'limits') {
        limits = e.event.value;
      }
    },
    onConnection: (c) => connections.push(c),
    blocked,
    silenceMs: () => presenceTtlMs(limits),
    heartbeatMs: () => presenceTtlMs(limits) / 3,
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

  test('reconnects at once after a stream that stayed open a heartbeat interval, and backs off only after failed attempts', async () => {
    const { clock, opens, connections, runner } = setup([
      'fail',
      'fail',
      'connect-stay-then-drop',
      'fail',
    ]);
    await runner.start();
    await clock.advance(3 * SECOND + HEARTBEAT + 7 * SECOND);
    // 0 fails, 1 fails, 3 connects and drops a heartbeat later: again at
    // once, which fails, then 1 s, 2 s and 4 s again.
    const end = 3 + HEARTBEAT / SECOND;
    expect(opens.map((o) => o.atMs / SECOND)).toEqual([
      0,
      1,
      3,
      end,
      end + 1,
      end + 3,
      end + 7,
    ]);
    expect(connections.slice(0, 4)).toEqual([
      'connecting',
      'reconnecting',
      'open',
      'reconnecting',
    ]);
    runner.stop();
  });

  test('a stream that stayed open a heartbeat interval is opened again at once when it ends', async () => {
    const { clock, opens, runner } = setup([
      'connect-stay-then-end',
      'connect-stay-then-end',
      'connect-then-hang',
    ]);
    await runner.start();
    await clock.advance(2 * HEARTBEAT);
    await vi.waitFor(() => expect(opens).toHaveLength(3));
    expect(opens.map((o) => o.atMs)).toEqual([0, HEARTBEAT, 2 * HEARTBEAT]);
    expect(opens.map((o) => o.previousStreamId)).toEqual([
      undefined,
      's1',
      's2',
    ]);
    runner.stop();
  });

  test('a stream that ends sooner is a failed attempt: the next ones wait the back-off steps', async () => {
    const { clock, opens, connections, runner } = setup(['connect-then-end']);
    await runner.start();
    await vi.waitFor(() => expect(connections.at(-1)).toBe('reconnecting'));
    await clock.advance(15 * SECOND);
    expect(opens.map((o) => o.atMs / SECOND)).toEqual([0, 1, 3, 7, 15]);
    // Each still takes the last one over.
    expect(opens.map((o) => o.previousStreamId)).toEqual([
      undefined,
      's1',
      's2',
      's3',
      's4',
    ]);
    expect(connections.slice(0, 3)).toEqual([
      'connecting',
      'open',
      'reconnecting',
    ]);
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
      'connect-stay-then-drop',
      'refuse',
      'connect-then-hang',
    ]);
    await runner.start();
    await clock.advance(HEARTBEAT);
    await vi.waitFor(() => expect(opens).toHaveLength(2));
    await clock.advance(SECOND);
    expect(opens).toEqual([
      { atMs: 0, previousStreamId: undefined, refusedStreamId: undefined },
      { atMs: HEARTBEAT, previousStreamId: 's1', refusedStreamId: undefined },
      {
        atMs: HEARTBEAT + SECOND,
        previousStreamId: undefined,
        refusedStreamId: 's1',
      },
    ]);
    runner.stop();
  });

  test('a paced reopen during a back-off waits it out, then opens a fresh stream', async () => {
    const { clock, opens, runner } = setup([
      'connect-stay-then-drop',
      'fail',
      'connect-then-hang',
    ]);
    await runner.start();
    // s1 dropped; the reconnect at once failed: a 1 s back-off runs.
    await clock.advance(HEARTBEAT);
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
      atMs: HEARTBEAT + SECOND,
      previousStreamId: undefined,
    });
    runner.stop();
  });

  test('a paced reopen of a stream open a heartbeat interval opens the next at once; of a younger one, after the back-off step', async () => {
    const { clock, opens, runner } = setup(['connect-then-hang']);
    await runner.start();
    await clock.advance(HEARTBEAT);
    runner.reopen(false, { paced: true });
    await vi.waitFor(() => expect(opens).toHaveLength(2));
    expect(opens[1]).toMatchObject({ atMs: HEARTBEAT, previousStreamId: 's1' });
    // s2 is new: its paced reopen waits 1 s.
    runner.reopen(false, { paced: true });
    await settled();
    await clock.advance(SECOND - 1);
    await settled();
    expect(opens).toHaveLength(2);
    await clock.advance(1);
    await vi.waitFor(() => expect(opens).toHaveLength(3));
    expect(opens[2]).toMatchObject({
      atMs: HEARTBEAT + SECOND,
      previousStreamId: 's2',
    });
    runner.stop();
  });

  test('a reopen that is not paced opens the next at once, however young the stream', async () => {
    const { opens, runner } = setup(['connect-then-hang']);
    await runner.start();
    runner.reopen(true);
    await vi.waitFor(() => expect(opens).toHaveLength(2));
    expect(opens[1]).toMatchObject({ atMs: 0, previousStreamId: undefined });
    runner.stop();
  });

  test('names the last connected stream when it reconnects', async () => {
    const { clock, opens, connections, runner } = setup([
      'connect-then-drop',
      'fail',
    ]);
    await runner.start();
    await vi.waitFor(() => expect(connections.at(-1)).toBe('reconnecting'));
    await clock.advance(3 * SECOND);
    await vi.waitFor(() => expect(opens).toHaveLength(3));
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
