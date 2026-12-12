import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import { describe, expect, test, vi } from 'vitest';
import { createTestWorld } from '../mock/testing/world.js';
import type { Clock } from './clock.js';
import { OPEN_WAIT_MS } from './stream.js';
import { rejection } from './testing/engine.js';
import type { TestClock } from './testing/clock.js';

/*
 * What the engine waits for, and what it leaves behind: calls that name the
 * stream wait for it to be open, and stop() ends every timer.
 */

const SECOND = 1000;

/** A clock that tracks the timers set through it and not yet run or cleared. */
function watchTimers(clock: TestClock): { clock: Clock; live: Set<number> } {
  const live = new Set<number>();
  return {
    live,
    clock: {
      now: () => clock.now(),
      setTimeout(fn, ms) {
        const id = clock.setTimeout(() => {
          live.delete(id);
          fn();
        }, ms);
        live.add(id);
        return id;
      },
      clearTimeout(id) {
        live.delete(id);
        clock.clearTimeout(id);
      },
    },
  };
}

/** A network that can go offline: Subscribe then fails at once. */
function flakyNetwork() {
  const net = { offline: false };
  const intercept: Interceptor = (next) => (req) => {
    if (net.offline && req.method.name === 'Subscribe') {
      return Promise.reject(new ConnectError('Offline.', Code.Unavailable));
    }
    return next(req);
  };
  return { net, intercept };
}

async function ownerWithClipboard(intercept?: Interceptor) {
  const world = createTestWorld();
  const engine = await world.device({ name: 'Mango', intercept });
  await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));
  const id = await engine.startClipboard([]);
  const deviceId = engine.getState().self.deviceId;
  const drop = async () => {
    const [s] = world.server.debug.streams(deviceId);
    world.server.debug.dropStream(s?.id ?? '');
    await vi.waitFor(() =>
      expect(engine.getState().connection).toBe('reconnecting'),
    );
  };
  return { world, engine, id, drop };
}

describe('calls made while the stream reconnects', () => {
  test('wait for the new stream and go out on it', async () => {
    const { world, engine, id, drop } = await ownerWithClipboard();
    await drop();
    const extended = engine.extend(id);
    await world.clock.advance(SECOND);
    await extended;
    expect(world.server.debug.calls('ExtendClipboard')).toBe(1);
  });

  test('fail with Unavailable when it does not open within OPEN_WAIT_MS', async () => {
    const { net, intercept } = flakyNetwork();
    const { world, engine, id, drop } = await ownerWithClipboard(intercept);
    net.offline = true;
    await drop();
    const failed = rejection(engine.extend(id));
    await world.clock.advance(OPEN_WAIT_MS - 1);
    expect(world.server.debug.calls('ExtendClipboard')).toBe(0);
    await world.clock.advance(1);
    expect((await failed).code).toBe(Code.Unavailable);
    expect(world.server.debug.calls('ExtendClipboard')).toBe(0);

    // Back online, the next call goes out once the stream is open again:
    // the reconnects after the drop were due at 1, 3 and 7 s, the next at 15.
    net.offline = false;
    const extended = engine.extend(id);
    await world.clock.advance(5 * SECOND);
    await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));
    await extended;
    expect(world.server.debug.calls('ExtendClipboard')).toBe(1);
  });
});

describe('stop', () => {
  test('ends every timer the engine set, creates and waits included', async () => {
    const world = createTestWorld();
    const watched = watchTimers(world.clock);
    let creates = 0;
    let release = () => {};
    // The first create's request is lost; the second's response is held.
    const intercept: Interceptor = (next) => async (req) => {
      if (req.method.name !== 'CreateClipboard') return next(req);
      if (++creates === 1) {
        throw new ConnectError('The request was lost.', Code.Unavailable);
      }
      const res = await next(req);
      await new Promise<void>((resolve, reject) => {
        release = resolve;
        req.signal.addEventListener('abort', () =>
          reject(new ConnectError('Aborted.', Code.Canceled)),
        );
      });
      return res;
    };
    const engine = await world.device({
      name: 'Mango',
      intercept,
      clock: watched.clock,
    });
    await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));
    // A failed create keeps its key pair, with an expiry timer.
    await rejection(engine.startClipboard([]));
    // A create on its way while the stream drops, its snapshot lost with the
    // stream: the reconnect waits for it.
    world.server.debug.holdEvents(true);
    const started = rejection(engine.startClipboard([]));
    await vi.waitFor(() => expect(creates).toBe(2));
    const [s] = world.server.debug.streams(engine.getState().self.deviceId);
    world.server.debug.dropStream(s?.id ?? '');
    world.server.debug.holdEvents(false);
    await vi.waitFor(() =>
      expect(engine.getState().connection).toBe('reconnecting'),
    );
    // A call that names the stream waits for it to open again.
    const lookup = rejection(engine.joinByCode('ABC-DEF'));
    await world.clock.advance(SECOND);
    expect(watched.live.size).toBeGreaterThan(0);

    engine.stop();
    expect(watched.live.size).toBe(0);
    expect((await started).code).toBe(Code.Unavailable);
    expect((await lookup).code).toBe(Code.Unavailable);
    expect(world.server.debug.calls('LookupClipboard')).toBe(0);
    release();
    expect(engine.getState().connection).toBe('stopped');
  });
});
