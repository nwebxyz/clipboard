import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import { STREAM_OPEN_WAIT } from '@clipboard/config';
import { describe, expect, test, vi } from 'vitest';
import { createTestWorld } from '../mock/testing/world.js';
import { rejection } from './testing/engine.js';
import { watchTimers } from './testing/clock.js';

/*
 * What the engine waits for, and what it leaves behind: calls that name the
 * stream wait for it to be open, and stop() ends every timer.
 */

const SECOND = 1000;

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
    // The new stream's events wait: the tab stays reconnecting meanwhile.
    world.server.debug.holdEvents(true);
    await drop();
    const extended = engine.extend(id);
    await world.clock.advance(SECOND);
    expect(world.server.debug.calls('ExtendClipboard')).toBe(0);
    world.server.debug.holdEvents(false);
    await extended;
    expect(world.server.debug.calls('ExtendClipboard')).toBe(1);
  });

  test('fail with Unavailable when it does not open within STREAM_OPEN_WAIT', async () => {
    const { net, intercept } = flakyNetwork();
    const { world, engine, id, drop } = await ownerWithClipboard(intercept);
    net.offline = true;
    await drop();
    const failed = rejection(engine.extend(id));
    await world.clock.advance(STREAM_OPEN_WAIT - 1);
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
    let held = false;
    let release = () => {};
    // The first create's request is lost; the second's response is held.
    const intercept: Interceptor = (next) => async (req) => {
      if (req.method.name !== 'CreateClipboard') return next(req);
      if (++creates === 1) {
        throw new ConnectError('The request was lost.', Code.Unavailable);
      }
      const res = await next(req);
      held = true;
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
    // Dropped only once the server made the clipboard: the handler reads the
    // stream after hashing the device secret, so a drop as the call leaves
    // would make it answer "Unknown stream." instead.
    await vi.waitFor(() => expect(held).toBe(true));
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
