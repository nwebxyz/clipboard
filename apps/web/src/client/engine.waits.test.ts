import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import {
  CALL_WAIT,
  RECONNECT_BACKOFF,
  STREAM_OPEN_WAIT,
} from '@clipboard/config';
import { Item_State } from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import { createTestWorld } from '../mock/testing/world';
import { clipboardOf, rejection } from './testing/engine';
import { watchTimers } from './testing/clock';
import { KB, lastMine, until } from './testing/items';

/*
 * What the engine waits for, and what it leaves behind: calls that name the
 * stream wait for it to be open, a call gets CALL_WAIT for its answer (but
 * CompleteItem), and stop() ends every timer.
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

/** How `p` settled so far. */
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
 * Holds the first call to `method` for good: with `reach`, once the server
 * has it (its answer is lost), else before (the call is lost). It heeds no
 * signal, like a network that hangs.
 */
function hangFirst(method: string, reach: boolean) {
  const seen = { held: false };
  const intercept: Interceptor = (next) => async (req) => {
    if (req.method.name !== method || seen.held) {
      return next(req);
    }
    if (reach) {
      await next(req);
    }
    seen.held = true;
    return new Promise<never>(() => {});
  };
  return { seen, intercept };
}

describe('a call that gets no answer within CALL_WAIT', () => {
  test('a start whose CreateClipboard never reaches the API fails then, as a dropped one', async () => {
    const world = createTestWorld();
    const { seen, intercept } = hangFirst('CreateClipboard', false);
    const engine = await world.device({ name: 'Mango', intercept });
    await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));
    const started = watch(engine.startClipboard([]));
    await vi.waitFor(() => expect(seen.held).toBe(true));
    await world.clock.advance(CALL_WAIT - 1);
    expect(started.settled).toBe(false);
    await world.clock.advance(1);
    await vi.waitFor(() => expect(started.settled).toBe(true));
    expect(ConnectError.from(started.error).code).toBe(Code.DeadlineExceeded);
    expect(engine.getState().clipboards).toEqual([]);
    // The next start goes as usual.
    const id = await engine.startClipboard([]);
    expect(clipboardOf(engine, id).role).toBe('owner');
  });

  test('a start whose answer is lost resolves then with the clipboard the stream brought', async () => {
    const world = createTestWorld();
    const { seen, intercept } = hangFirst('CreateClipboard', true);
    const engine = await world.device({ name: 'Mango', intercept });
    await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));
    const started = watch(engine.startClipboard([]));
    await vi.waitFor(() => expect(seen.held).toBe(true));
    // Its snapshot came on the stream: the tab took it for its own.
    await vi.waitFor(() =>
      expect(engine.getState().clipboards.map((c) => c.role)).toEqual([
        'owner',
      ]),
    );
    await world.clock.advance(CALL_WAIT - 1);
    expect(started.settled).toBe(false);
    await world.clock.advance(1);
    await vi.waitFor(() => expect(started.settled).toBe(true));
    expect(started.value).toBe(engine.getState().clipboards[0]?.clipboard.id);
  });

  test('a join whose RequestJoin gets no answer fails then, and its card goes', async () => {
    const world = createTestWorld();
    const owner = await world.device({ name: 'Mango' });
    const { seen, intercept } = hangFirst('RequestJoin', false);
    const kiwi = await world.device({ name: 'Kiwi', intercept });
    await vi.waitFor(() => expect(kiwi.getState().connection).toBe('open'));
    const id = await owner.startClipboard([]);
    const code = clipboardOf(owner, id).clipboard.code;
    const joined = watch(kiwi.joinByCode(code));
    await vi.waitFor(() => expect(seen.held).toBe(true));
    await world.clock.advance(CALL_WAIT);
    await vi.waitFor(() => expect(joined.settled).toBe(true));
    expect(ConnectError.from(joined.error).code).toBe(Code.DeadlineExceeded);
    expect(kiwi.getState().clipboards).toEqual([]);
  });

  test('an upload call with no answer goes again, as after a dropped connection', async () => {
    // Slow storage: four parts at a time, each taking 20 clock seconds.
    const world = createTestWorld({ storageDelayMs: 20 * SECOND });
    const { seen, intercept } = hangFirst('UpdateUploadProgress', false);
    const engine = await world.device({ name: 'Mango', intercept });
    await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));
    const id = await engine.startClipboard([]);
    await engine.addItems(id, [
      { kind: 'file', file: new File([new Uint8Array(2560 * KB)], 'big.bin') },
    ]);
    // The first report, once the first parts are in, gets no answer.
    await until(world.clock, () => expect(seen.held).toBe(true));
    await world.clock.advance(CALL_WAIT - 1);
    expect(world.server.debug.calls('UpdateUploadProgress')).toBe(0);
    // Then it goes again, uncounted, while the upload still runs (the next
    // report may follow it at once).
    await world.clock.advance(1 + (RECONNECT_BACKOFF[0] ?? 0));
    await vi.waitFor(() =>
      expect(
        world.server.debug.calls('UpdateUploadProgress'),
      ).toBeGreaterThanOrEqual(1),
    );
    expect(lastMine(engine, id).item.state).toBe(Item_State.UPLOADING);
    await until(world.clock, () =>
      expect(lastMine(engine, id)).toMatchObject({
        item: { state: Item_State.READY },
      }),
    );
    expect(lastMine(engine, id).upload?.failed).toBeUndefined();
  });
});

describe('CompleteItem', () => {
  test('has no deadline: one answered after 45 s completes once, with nothing sent again, while another call still times out at CALL_WAIT', async () => {
    const SLOW = 45 * SECOND;
    const world = createTestWorld();
    const seen = { completes: 0, answered: false };
    const hangExtend = hangFirst('ExtendClipboard', false);
    // CompleteItem reaches the API, and its answer takes SLOW.
    const intercept: Interceptor = (next) => async (req) => {
      if (req.method.name !== 'CompleteItem') {
        return hangExtend.intercept(next)(req);
      }
      seen.completes++;
      const res = await next(req);
      await new Promise<void>((resolve) =>
        world.clock.setTimeout(resolve, SLOW),
      );
      seen.answered = true;
      return res;
    };
    const engine = await world.device({ name: 'Mango', intercept });
    await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));
    const id = await engine.startClipboard([]);
    await engine.addItems(id, [{ kind: 'text', text: 'Boarding at gate 12' }]);
    await until(world.clock, () => expect(seen.completes).toBe(1));
    const extended = watch(engine.extend(id));
    await vi.waitFor(() => expect(hangExtend.seen.held).toBe(true));

    await world.clock.advance(CALL_WAIT);
    // Another request/response call: its deadline as before.
    await vi.waitFor(() => expect(extended.settled).toBe(true));
    expect(ConnectError.from(extended.error).code).toBe(Code.DeadlineExceeded);
    // CompleteItem: still waiting for its answer, and not sent again.
    expect(seen.answered).toBe(false);

    await world.clock.advance(SLOW - CALL_WAIT);
    await until(world.clock, () => expect(seen.answered).toBe(true));
    await until(world.clock, () =>
      expect(lastMine(engine, id)).toMatchObject({
        item: { state: Item_State.READY },
      }),
    );
    await world.clock.advance(CALL_WAIT);
    expect(lastMine(engine, id).upload?.failed).toBeUndefined();
    expect(seen.completes).toBe(1);
    expect(world.server.debug.calls('CompleteItem')).toBe(1);
    expect(world.server.debug.calls('CreateItem')).toBe(1);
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
      if (req.method.name !== 'CreateClipboard') {
        return next(req);
      }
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
