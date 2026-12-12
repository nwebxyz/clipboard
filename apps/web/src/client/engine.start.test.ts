import { timestampMs } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import { Tier } from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import {
  createTestWorld,
  type DeviceOptions,
  type TestWorld,
} from '../mock/testing/world.js';
import { CREATE_WAIT_MS } from './pending.js';
import { PRESENCE_TTL_MS } from './stream.js';
import { clipboardOf, rejection } from './testing/engine.js';
import type { Engine } from './types.js';

/*
 * Starting a clipboard when the network gets in the way (docs/clipboards.md,
 * "A lost response"): the tab recognises a clipboard it made by its
 * owner_public_key, and a reconnect names every clipboard the tab owns.
 */

const SECOND = 1000;
const MINUTE = 60 * SECOND;

const isCreate = (method: { name: string }) =>
  method.name === 'CreateClipboard';

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

/** Lets CreateClipboard reach the server, then loses its response. */
const loseCreateResponse: Interceptor = (next) => async (req) => {
  const res = await next(req);
  if (!isCreate(req.method)) return res;
  throw new ConnectError('The response was lost.', Code.Unavailable);
};

/**
 * Lets CreateClipboard reach the server, then holds its response until
 * `release`, or until the call is aborted.
 */
function holdCreateResponse() {
  const created = deferred();
  const release = deferred();
  const intercept: Interceptor = (next) => async (req) => {
    const res = await next(req);
    if (!isCreate(req.method)) return res;
    created.resolve();
    await new Promise<void>((resolve, reject) => {
      void release.promise.then(resolve);
      req.signal.addEventListener('abort', () =>
        reject(new ConnectError('Aborted.', Code.Canceled)),
      );
    });
    return res;
  };
  return { intercept, created: created.promise, release: release.resolve };
}

async function openDevice(o: DeviceOptions) {
  const world = createTestWorld();
  const engine = await world.device(o);
  await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));
  const deviceId = engine.getState().self.deviceId;
  const stream = () => {
    const [s, ...more] = world.server.debug.streams(deviceId);
    if (!s || more.length > 0) throw new Error('expected one open stream');
    return s;
  };
  return { world, engine, stream };
}

/** Drops the tab's stream with whatever it still had to send. */
async function dropStream(
  { world, engine }: { world: TestWorld; engine: Engine },
  streamId: string,
) {
  world.server.debug.dropStream(streamId);
  world.server.debug.holdEvents(false);
  await vi.waitFor(() =>
    expect(engine.getState().connection).toBe('reconnecting'),
  );
}

describe('a CreateClipboard whose response is lost', () => {
  test('the clipboard comes on the stream and is adopted as owner, with the idle TTL', async () => {
    const { world, engine } = await openDevice({
      name: 'Mango',
      intercept: loseCreateResponse,
    });
    // Its snapshot comes only after the call has failed.
    world.server.debug.holdEvents(true);
    const err = await rejection(engine.startClipboard([]));
    expect(err.code).toBe(Code.Unavailable);
    expect(world.server.debug.calls('CreateClipboard')).toBe(1);
    expect(engine.getState().clipboards).toEqual([]);

    world.server.debug.holdEvents(false);
    await vi.waitFor(() =>
      expect(engine.getState().clipboards).toHaveLength(1),
    );
    const [c] = engine.getState().clipboards;
    expect(c?.role).toBe('owner');
    expect(c?.idleTtlMs).toBe(10 * MINUTE);
    // The server agrees: this tab owns it.
    const id = c?.clipboard.id ?? '';
    await world.clock.advance(MINUTE);
    await engine.extend(id);
    await vi.waitFor(() => {
      const expires = clipboardOf(engine, id).clipboard.idleExpiresAt;
      expect(expires && timestampMs(expires)).toBe(11 * MINUTE);
    });
  });

  test('a call that never reached the server: its key pair goes after PRESENCE_TTL', async () => {
    // Each lost request, as it would reach the server late.
    const late: (() => Promise<unknown>)[] = [];
    const loseCreateRequest: Interceptor = (next) => (req) => {
      if (!isCreate(req.method)) return next(req);
      late.push(() => next({ ...req, signal: new AbortController().signal }));
      return Promise.reject(
        new ConnectError('The request was lost.', Code.Unavailable),
      );
    };
    // Signed in, so the server lets this tab have both.
    const { world, engine } = await openDevice({
      name: 'Mango',
      user: { id: 'sam', name: 'Sam', tier: Tier.FREE },
      intercept: loseCreateRequest,
    });
    for (let i = 0; i < 2; i++) {
      const err = await rejection(engine.startClipboard([]));
      expect(err.code).toBe(Code.Unavailable);
    }
    expect(world.server.debug.calls('CreateClipboard')).toBe(0);

    // Just inside PRESENCE_TTL, a clipboard with the first owner key is adopted.
    await world.clock.advance(PRESENCE_TTL_MS - 1);
    await late[0]?.();
    await vi.waitFor(() =>
      expect(engine.getState().clipboards).toHaveLength(1),
    );
    const [first] = engine.getState().clipboards;
    expect(first?.role).toBe('owner');

    // Past it the second key pair is gone: its clipboard finds nothing to adopt.
    await world.clock.advance(1);
    await late[1]?.();
    expect(world.server.debug.calls('CreateClipboard')).toBe(2);
    // Events come in order: once the extend's snapshot is in, so is the other.
    const id = first?.clipboard.id ?? '';
    await engine.extend(id);
    await vi.waitFor(() => {
      const expires = clipboardOf(engine, id).clipboard.idleExpiresAt;
      expect(expires && timestampMs(expires)).toBe(
        PRESENCE_TTL_MS + 10 * MINUTE,
      );
    });
    expect(engine.getState().clipboards.map((c) => c.clipboard.id)).toEqual([
      id,
    ]);
  });
});

describe('a stream that drops during CreateClipboard', () => {
  test('the reconnect waits for the response and names the clipboard', async () => {
    const hold = holdCreateResponse();
    const device = await openDevice({
      name: 'Mango',
      intercept: hold.intercept,
    });
    const { world, engine, stream } = device;
    const old = stream();
    // Its snapshot is lost with the stream, so only the response tells the tab.
    world.server.debug.holdEvents(true);
    const started = engine.startClipboard([]);
    await hold.created;
    await dropStream(device, old.id);

    // The reconnect is due, but waits for the call on its way.
    await world.clock.advance(1 * SECOND);
    expect(world.server.debug.calls('Subscribe')).toBe(1);
    hold.release();
    const id = await started;
    await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));

    // The new stream named it, and the server moved it there.
    const now = stream();
    expect(now.previousStreamId).toBe(old.id);
    expect(now.clipboardIds).toEqual([id]);
    const c = clipboardOf(engine, id);
    expect(c.role).toBe('owner');
    expect(c.idleTtlMs).toBe(10 * MINUTE);
    await engine.extend(id);
    await vi.waitFor(() => {
      const expires = clipboardOf(engine, id).clipboard.idleExpiresAt;
      expect(expires && timestampMs(expires)).toBe(1 * SECOND + 10 * MINUTE);
    });
  });

  test('a response that takes too long is given up, and the reconnect goes on without it', async () => {
    const hold = holdCreateResponse();
    const device = await openDevice({
      name: 'Mango',
      intercept: hold.intercept,
    });
    const { world, engine, stream } = device;
    const old = stream();
    world.server.debug.holdEvents(true);
    const started = rejection(engine.startClipboard([]));
    await hold.created;
    await dropStream(device, old.id);

    await world.clock.advance(1 * SECOND);
    expect(world.server.debug.calls('Subscribe')).toBe(1);
    await world.clock.advance(CREATE_WAIT_MS);
    expect((await started).code).toBe(Code.Unavailable);
    await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));

    // No owner card the server doesn't agree with: it never reached this stream.
    expect(stream().clipboardIds).toEqual([]);
    expect(engine.getState().clipboards).toEqual([]);
    hold.release();
    // A new one can start on the new stream.
    const id = await engine.startClipboard([]);
    expect(clipboardOf(engine, id).role).toBe('owner');
  });
});
