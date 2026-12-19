import { Code, ConnectError } from '@connectrpc/connect';
import { RECONNECT_BACKOFF } from '@clipboard/config';
import { describe, expect, test } from 'vitest';
import type { StreamReady } from '../ready';
import { createTestClock } from '../testing/clock';
import { rideOut } from './drops';

/*
 * rideOut tells a dropped connection from an answer: no answer, the stream
 * away, or not_found / unavailable for a stream that's gone since go again
 * after the back-off; the same answers while that stream is open, and any
 * other error, are answers the caller counts.
 */

/** Lets the promise chains under way settle: one real macrotask. */
const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** A stream that's open until a test says otherwise. */
function scene() {
  const clock = createTestClock();
  const state = { open: true, id: 's-1', gone: false };
  const ready: StreamReady = {
    streamId: async () => {
      if (!state.open) {
        throw new ConnectError('Not open.', Code.Unavailable);
      }
      return state.id;
    },
    gone: () => state.gone,
    isOpen: (id) => state.open && state.id === id,
    onConnection: () => undefined,
    stop: () => undefined,
  };
  return { clock, state, deps: { clock, ready } };
}

describe('rideOut', () => {
  test.each([
    ['not_found', Code.NotFound],
    ['unavailable', Code.Unavailable],
  ])(
    'a %s answer for a stream that has gone since is a drop: it goes again on the new stream after the back-off',
    async (_, code) => {
      const { clock, state, deps } = scene();
      const named: string[] = [];
      const result = rideOut(deps, new AbortController().signal, async (id) => {
        named.push(id);
        if (named.length === 1) {
          // The stream goes while the call is on its way.
          state.open = false;
          throw new ConnectError('The stream is gone.', code);
        }
        return 'answer';
      });
      await settled();
      state.id = 's-2';
      state.open = true;
      await clock.advance(RECONNECT_BACKOFF[0]!);
      expect(await result).toBe('answer');
      expect(named).toEqual(['s-1', 's-2']);
    },
  );

  test.each([
    ['not_found', Code.NotFound],
    ['unavailable', Code.Unavailable],
  ])(
    'a %s answer while the stream it named is open is an answer',
    async (_, code) => {
      const { deps } = scene();
      let calls = 0;
      const err = new ConnectError('An answer.', code);
      await expect(
        rideOut(deps, new AbortController().signal, async () => {
          calls++;
          throw err;
        }),
      ).rejects.toBe(err);
      expect(calls).toBe(1);
    },
  );

  test('no answer goes again, uncounted, for as long as it takes', async () => {
    const { clock, deps } = scene();
    let calls = 0;
    const result = rideOut(deps, new AbortController().signal, async () => {
      if (++calls <= 8) {
        throw ConnectError.from(new TypeError('Failed to fetch'));
      }
      return 'answer';
    });
    for (const ms of [...RECONNECT_BACKOFF, ...RECONNECT_BACKOFF]) {
      await settled();
      await clock.advance(ms);
    }
    expect(await result).toBe('answer');
    expect(calls).toBe(9);
  });

  test('the back-off steps count drops in a row: a try that got somewhere starts them again', async () => {
    const { clock, deps } = scene();
    const at: number[] = [];
    const result = rideOut(
      deps,
      new AbortController().signal,
      async (_id, progressed) => {
        at.push(clock.now());
        // The third try got bytes before it dropped.
        if (at.length === 3) {
          progressed();
        }
        if (at.length <= 4) {
          throw ConnectError.from(new TypeError('Failed to fetch'));
        }
        return 'answer';
      },
    );
    const [first = 0, second = 0] = RECONNECT_BACKOFF;
    for (const ms of [first, second, first, second]) {
      await settled();
      await clock.advance(ms);
    }
    expect(await result).toBe('answer');
    // After the third, the steps start again from the first.
    const waits = at.slice(1).map((t, i) => t - at[i]!);
    expect(waits).toEqual([first, second, first, second]);
  });

  test('a stream gone for good, or an abort, ends it', async () => {
    const { state, deps } = scene();
    state.gone = true;
    await expect(
      rideOut(deps, new AbortController().signal, async () => {
        throw ConnectError.from(new TypeError('Failed to fetch'));
      }),
    ).rejects.toThrow('Failed to fetch');

    state.gone = false;
    const stop = new AbortController();
    const waiting = rideOut(deps, stop.signal, async () => {
      throw ConnectError.from(new TypeError('Failed to fetch'));
    });
    await settled();
    stop.abort(new Error('Stopped.'));
    await expect(waiting).rejects.toThrow('Stopped.');
  });
});
