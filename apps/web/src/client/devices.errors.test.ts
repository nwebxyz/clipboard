import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import {
  RECONNECT_BACKOFF,
  STREAM_OPEN_WAIT,
  SUGGESTED_HOSTED_MAX_DEVICES,
} from '@clipboard/config';
import {
  type Clipboard,
  Clipboard_CloseReason,
  Clipboard_State,
  DeviceError_Reason,
  DeviceErrorSchema,
  type LeaveClipboardsRequest,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import { prepareDevice, startDevice } from '../mock/testing/devices';
import {
  createTestWorld,
  MOCK_LOGIN_DELAY_MS,
  reconnected,
  SAM,
  streamLasts,
  type TestWorld,
} from '../mock/testing/world';
import { deviceIdOf } from './testing/joining';
import type { Engine } from './types';

/*
 * The device errors the client acts on (docs/devices.md, "Errors the client
 * acts on", "Renaming", "Logging in and out"): whichever call the API
 * refuses the device on, the tab makes a new identity and keeps its name;
 * past the device limit it stays unregistered and says why; a logout makes a
 * new name too, and says so when the old device couldn't be removed.
 */

/** Lets the promise chains under way settle: one real macrotask. */
const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const listed = (e: Engine, deviceId: string) =>
  e.getState().myDevices.some((d) => d.id === deviceId);

function deviceError(code: Code, reason: DeviceError_Reason): ConnectError {
  return new ConnectError('Refused.', code, undefined, [
    { desc: DeviceErrorSchema, value: { reason } },
  ]);
}

/** Names a first device `first`, and every new one after it `then`. */
function names(first: string, then: string): () => string {
  let made = 0;
  return () => (made++ === 0 ? first : then);
}

/** Refuses the next call of `method` once `armed.on`, as the API would. */
function refuseOnce(
  method: string,
  err: () => ConnectError,
): { armed: { on: boolean }; intercept: Interceptor } {
  const armed = { on: false };
  const intercept: Interceptor = (next) => (req) => {
    if (!armed.on || req.method.name !== method) {
      return next(req);
    }
    armed.on = false;
    return Promise.reject(err());
  };
  return { armed, intercept };
}

/** Records every closed clipboard the server publishes. */
function closedOf(world: TestWorld): Map<string, Clipboard> {
  const closed = new Map<string, Clipboard>();
  world.server.on('clipboard', (c) => {
    if (c.state === Clipboard_State.CLOSED) {
      closed.set(c.id, c);
    }
  });
  return closed;
}

async function login(world: TestWorld, engine: Engine) {
  const loggedIn = engine.login();
  await world.clock.advance(MOCK_LOGIN_DELAY_MS);
  await loggedIn;
}

describe('the API refuses this device', () => {
  test('an invalid device secret on the stream: a new identity with the same name, on a fresh stream', async () => {
    const world = createTestWorld();
    const armed = { on: false };
    const mango = await world.device({
      name: 'Mango',
      makeName: names('Mango', 'Kiwi'),
      // Sends a malformed secret on the next stream.
      intercept: (next) => (req) => {
        if (armed.on && req.method.name === 'Subscribe') {
          armed.on = false;
          req.header.set('x-device-secret', 'not-a-secret');
        }
        return next(req);
      },
    });
    const before = deviceIdOf(mango);
    const id = await mango.startClipboard([]);
    const closed = closedOf(world);
    const [old] = world.server.debug.streams(before);

    await streamLasts(world, mango);
    armed.on = true;
    world.server.debug.dropStream(old?.id ?? '');
    await vi.waitFor(() => expect(deviceIdOf(mango)).not.toBe(before));
    // The refused attempt never connected: the new one waits its step.
    await world.clock.advance(RECONNECT_BACKOFF[0]!);
    await vi.waitFor(() => expect(mango.getState().connection).toBe('open'));
    expect(mango.getState().self.name).toBe('Mango');
    const [fresh] = world.server.debug.streams(deviceIdOf(mango));
    expect(fresh?.previousStreamId).toBeUndefined();
    // A clipboard can't survive a device ID change: left.
    expect(mango.getState().clipboards).toEqual([]);
    await vi.waitFor(() =>
      expect(closed.get(id)?.closeReason).toBe(
        Clipboard_CloseReason.OWNER_LEFT,
      ),
    );
  });

  test.each([
    [
      'the stream',
      'Subscribe',
      Code.PermissionDenied,
      DeviceError_Reason.REGISTERED_TO_ANOTHER_USER,
    ],
    [
      'another call',
      'ExtendClipboard',
      Code.PermissionDenied,
      DeviceError_Reason.REGISTERED_TO_ANOTHER_USER,
    ],
    [
      'another call',
      'ExtendClipboard',
      Code.Unauthenticated,
      DeviceError_Reason.DEVICE_SECRET_INVALID,
    ],
  ])(
    'refused by %s (%s, %s): a new identity with the same name, registered, its clipboards left',
    async (_, method, code, reason) => {
      const world = createTestWorld();
      const prepared = await prepareDevice('Mango');
      const { armed, intercept } = refuseOnce(method, () =>
        deviceError(code, reason),
      );
      const mango = await startDevice(world, prepared, {
        makeName: names('Mango', 'Kiwi'),
        intercept,
      });
      await vi.waitFor(() =>
        expect(listed(mango, prepared.deviceId)).toBe(true),
      );
      const id = await mango.startClipboard([]);
      const created = world.server.debug.calls('CreateDevice');

      await streamLasts(world, mango);
      armed.on = true;
      if (method === 'Subscribe') {
        const [old] = world.server.debug.streams(prepared.deviceId);
        world.server.debug.dropStream(old?.id ?? '');
      } else {
        await expect(mango.extend(id)).rejects.toThrow();
      }
      await vi.waitFor(() =>
        expect(deviceIdOf(mango)).not.toBe(prepared.deviceId),
      );
      // A refused stream never connected: the new one waits its step. An
      // open stream ended by the renewal is opened again at once.
      if (method === 'Subscribe') {
        await world.clock.advance(RECONNECT_BACKOFF[0]!);
      }
      await vi.waitFor(() => {
        expect(mango.getState().connection).toBe('open');
        expect(listed(mango, deviceIdOf(mango))).toBe(true);
      });
      expect(mango.getState().self.name).toBe('Mango');
      expect((await prepared.stored()).name).toBe('Mango');
      expect(mango.getState().user).toEqual(SAM);
      expect(world.server.debug.calls('CreateDevice')).toBe(created + 1);
      expect(mango.getState().clipboards).toEqual([]);
      expect(world.server.debug.calls('LeaveClipboards')).toBe(1);
    },
  );

  test('a refusal that repeats makes one new identity, then backs off with it', async () => {
    const world = createTestWorld();
    const prepared = await prepareDevice('Mango');
    // Every stream is refused once armed, as a proxy that mangles the
    // secret would make it.
    const armed = { on: false };
    const sent: { at: number; secret: string | null }[] = [];
    const mango = await startDevice(world, prepared, {
      intercept: (next) => (req) => {
        if (!armed.on || req.method.name !== 'Subscribe') {
          return next(req);
        }
        sent.push({
          at: world.clock.now(),
          secret: req.header.get('x-device-secret'),
        });
        return Promise.reject(
          deviceError(
            Code.Unauthenticated,
            DeviceError_Reason.DEVICE_SECRET_INVALID,
          ),
        );
      },
    });
    try {
      const created = world.server.debug.calls('CreateDevice');
      const [old] = world.server.debug.streams(prepared.deviceId);
      await streamLasts(world, mango);
      armed.on = true;
      const from = world.clock.now();
      world.server.debug.dropStream(old?.id ?? '');
      // The stream had connected: the first reconnect goes at once, and is
      // refused. One new identity, registered.
      await vi.waitFor(() => {
        expect(deviceIdOf(mango)).not.toBe(prepared.deviceId);
        expect(world.server.debug.calls('CreateDevice')).toBe(created + 1);
      });
      await settled();
      expect(sent).toHaveLength(1);
      // Then RECONNECT_BACKOFF, as for any failed attempt: 1 s, 2 s, 4 s.
      const [first = 0, second = 0, third = 0] = RECONNECT_BACKOFF;
      for (const step of [first, second, third]) {
        const before = sent.length;
        await world.clock.advance(step - 1);
        await settled();
        expect(sent).toHaveLength(before);
        await world.clock.advance(1);
        await vi.waitFor(() => expect(sent).toHaveLength(before + 1));
      }
      expect(sent.map((s) => s.at - from)).toEqual([
        0,
        first,
        first + second,
        first + second + third,
      ]);
      // The refused one, then the new one each time: no third identity.
      const [refused, ...after] = sent.map((s) => s.secret);
      expect(new Set(after).size).toBe(1);
      expect(after[0]).not.toBe(refused);
      expect(world.server.debug.calls('CreateDevice')).toBe(created + 1);
    } finally {
      mango.stop();
    }
  });

  test('backed off on a refusal that repeats, it connects with the new identity once the refusal stops', async () => {
    const world = createTestWorld();
    const prepared = await prepareDevice('Mango');
    const armed = { on: false };
    const sent: (string | null)[] = [];
    const mango = await startDevice(world, prepared, {
      intercept: (next) => (req) => {
        if (req.method.name !== 'Subscribe') {
          return next(req);
        }
        sent.push(req.header.get('x-device-secret'));
        if (!armed.on) {
          return next(req);
        }
        return Promise.reject(
          deviceError(
            Code.Unauthenticated,
            DeviceError_Reason.DEVICE_SECRET_INVALID,
          ),
        );
      },
    });
    try {
      await streamLasts(world, mango);
      const [old] = world.server.debug.streams(prepared.deviceId);
      const before = sent.length;
      armed.on = true;
      world.server.debug.dropStream(old?.id ?? '');
      await vi.waitFor(() =>
        expect(deviceIdOf(mango)).not.toBe(prepared.deviceId),
      );
      const renewed = deviceIdOf(mango);
      // Refused again with the new secret after the first step.
      const [first = 0, second = 0] = RECONNECT_BACKOFF;
      await world.clock.advance(first);
      await vi.waitFor(() => expect(sent).toHaveLength(before + 2));

      // The refusal stops: the next step connects, as the same new device.
      armed.on = false;
      await world.clock.advance(second);
      await vi.waitFor(() => expect(mango.getState().connection).toBe('open'));
      expect(deviceIdOf(mango)).toBe(renewed);
      expect(world.server.debug.streams(renewed)).toHaveLength(1);
      const [refused, ...after] = sent.slice(before);
      expect(after).toHaveLength(2);
      expect(new Set(after).size).toBe(1);
      expect(after[0]).not.toBe(refused);

      // Connected as it: a later refusal makes a new identity again.
      await streamLasts(world, mango);
      armed.on = true;
      world.server.debug.dropStream(
        world.server.debug.streams(renewed)[0]?.id ?? '',
      );
      await vi.waitFor(() => expect(deviceIdOf(mango)).not.toBe(renewed));
    } finally {
      mango.stop();
    }
  });

  test('once a stream of the new identity connects, a later refusal renews again', async () => {
    const world = createTestWorld();
    const prepared = await prepareDevice('Mango');
    const { armed, intercept } = refuseOnce('ExtendClipboard', () =>
      deviceError(
        Code.PermissionDenied,
        DeviceError_Reason.REGISTERED_TO_ANOTHER_USER,
      ),
    );
    const mango = await startDevice(world, prepared, { intercept });
    const ids = [deviceIdOf(mango)];
    for (let i = 0; i < 2; i++) {
      const id = await mango.startClipboard([]);
      await streamLasts(world, mango);
      armed.on = true;
      await expect(mango.extend(id)).rejects.toThrow();
      await vi.waitFor(() => {
        expect(deviceIdOf(mango)).not.toBe(ids.at(-1));
        expect(mango.getState().connection).toBe('open');
      });
      ids.push(deviceIdOf(mango));
    }
    expect(new Set(ids).size).toBe(3);
  });

  test('the leave before a new identity goes without the login token, one clipboard per call', async () => {
    const world = createTestWorld();
    const prepared = await prepareDevice('Mango');
    const { armed, intercept: refuse } = refuseOnce('ExtendClipboard', () =>
      deviceError(
        Code.PermissionDenied,
        DeviceError_Reason.REGISTERED_TO_ANOTHER_USER,
      ),
    );
    const leaves: { ids: string[]; authorization: string | null }[] = [];
    const mango = await startDevice(world, prepared, {
      intercept: (next) => {
        const refusing = refuse(next);
        return (req) => {
          if (req.method.name === 'LeaveClipboards' && !req.stream) {
            leaves.push({
              ids: [...(req.message as LeaveClipboardsRequest).clipboardIds],
              authorization: req.header.get('authorization'),
            });
          }
          return refusing(req);
        };
      },
    });
    const closed = closedOf(world);
    // Two: more than an anonymous list may name.
    const a = await mango.startClipboard([]);
    const b = await mango.startClipboard([]);

    await streamLasts(world, mango);
    armed.on = true;
    await expect(mango.extend(a)).rejects.toThrow();
    await vi.waitFor(() =>
      expect(deviceIdOf(mango)).not.toBe(prepared.deviceId),
    );
    // The API refuses a call with the token for a device registered to
    // another account (docs/devices.md): it goes without it.
    expect(leaves.map((l) => l.authorization)).toEqual([null, null]);
    expect(leaves.map((l) => l.ids).sort()).toEqual([[a], [b]].sort());
    await vi.waitFor(() => {
      expect(closed.get(a)?.closeReason).toBe(Clipboard_CloseReason.OWNER_LEFT);
      expect(closed.get(b)?.closeReason).toBe(Clipboard_CloseReason.OWNER_LEFT);
    });
  });

  test('several refusals at once make one new identity', async () => {
    const world = createTestWorld();
    const prepared = await prepareDevice('Mango');
    const armed = { on: false };
    const mango = await startDevice(world, prepared, {
      intercept: (next) => (req) =>
        armed.on && req.method.name === 'ExtendClipboard'
          ? Promise.reject(
              deviceError(
                Code.PermissionDenied,
                DeviceError_Reason.REGISTERED_TO_ANOTHER_USER,
              ),
            )
          : next(req),
    });
    const a = await mango.startClipboard([]);
    const b = await mango.startClipboard([]);
    const created = world.server.debug.calls('CreateDevice');

    await streamLasts(world, mango);
    armed.on = true;
    await Promise.all([
      expect(mango.extend(a)).rejects.toThrow(),
      expect(mango.extend(b)).rejects.toThrow(),
    ]);
    armed.on = false;
    await vi.waitFor(() => {
      expect(deviceIdOf(mango)).not.toBe(prepared.deviceId);
      expect(mango.getState().connection).toBe('open');
    });
    expect(world.server.debug.calls('CreateDevice')).toBe(created + 1);
  });
});

describe('a registration that fails', () => {
  /** Answers CreateDevice rate limited while `armed.on`; counts its tries. */
  function limitCreate() {
    const armed = { on: false, tries: 0 };
    const intercept: Interceptor = (next) => (req) => {
      if (req.method.name !== 'CreateDevice') {
        return next(req);
      }
      armed.tries++;
      if (!armed.on) {
        return next(req);
      }
      return Promise.reject(
        new ConnectError('Too many calls.', Code.ResourceExhausted),
      );
    };
    return { armed, intercept };
  }

  /** Drops the stream once it lasted a heartbeat: reopened at once. */
  async function reconnect(world: TestWorld, engine: Engine) {
    await streamLasts(world, engine);
    const [old] = world.server.debug.streams(deviceIdOf(engine));
    world.server.debug.dropStream(old?.id ?? '');
    await reconnected(world, engine, old?.id ?? '');
  }

  test('rate limited at start: it goes again by itself on the next reconnect, not before', async () => {
    const world = createTestWorld();
    const prepared = await prepareDevice('Mango');
    const { armed, intercept } = limitCreate();
    armed.on = true;
    const mango = await startDevice(world, prepared, { intercept });
    try {
      await vi.waitFor(() => expect(mango.getState().connection).toBe('open'));
      expect(armed.tries).toBe(1);
      expect(mango.getState().unregistered).toBeNull();
      // Not on the stream that was opening as it failed.
      await streamLasts(world, mango);
      expect(armed.tries).toBe(1);
      expect(listed(mango, prepared.deviceId)).toBe(false);

      armed.on = false;
      await reconnect(world, mango);
      await vi.waitFor(() =>
        expect(listed(mango, prepared.deviceId)).toBe(true),
      );
      expect(armed.tries).toBe(2);
      expect(world.server.debug.calls('CreateDevice')).toBe(1);
      // Registered: nothing more goes.
      await reconnect(world, mango);
      expect(armed.tries).toBe(2);
    } finally {
      mango.stop();
    }
  });

  test('rate limited again on the reconnect: it goes again on the one after', async () => {
    const world = createTestWorld();
    const prepared = await prepareDevice('Mango');
    const { armed, intercept } = limitCreate();
    armed.on = true;
    const mango = await startDevice(world, prepared, { intercept });
    try {
      await reconnect(world, mango);
      await vi.waitFor(() => expect(armed.tries).toBe(2));
      armed.on = false;
      await reconnect(world, mango);
      await vi.waitFor(() =>
        expect(listed(mango, prepared.deviceId)).toBe(true),
      );
      expect(armed.tries).toBe(3);
    } finally {
      mango.stop();
    }
  });

  test("a new identity's CreateDevice rate limited: it goes again on the next reconnect", async () => {
    const world = createTestWorld();
    const prepared = await prepareDevice('Mango');
    const { armed: refusing, intercept: refuse } = refuseOnce(
      'ExtendClipboard',
      () =>
        deviceError(
          Code.PermissionDenied,
          DeviceError_Reason.REGISTERED_TO_ANOTHER_USER,
        ),
    );
    const { armed, intercept: limit } = limitCreate();
    const mango = await startDevice(world, prepared, {
      intercept: (next) => refuse(limit(next)),
    });
    try {
      await vi.waitFor(() =>
        expect(listed(mango, prepared.deviceId)).toBe(true),
      );
      const id = await mango.startClipboard([]);
      await streamLasts(world, mango);
      const tries = armed.tries;
      armed.on = true;
      refusing.on = true;
      await expect(mango.extend(id)).rejects.toThrow();
      await vi.waitFor(() => {
        expect(deviceIdOf(mango)).not.toBe(prepared.deviceId);
        expect(mango.getState().connection).toBe('open');
      });
      const renewed = deviceIdOf(mango);
      expect(armed.tries).toBe(tries + 1);
      expect(listed(mango, renewed)).toBe(false);

      armed.on = false;
      await reconnect(world, mango);
      await vi.waitFor(() => expect(listed(mango, renewed)).toBe(true));
      expect(armed.tries).toBe(tries + 2);
      expect(deviceIdOf(mango)).toBe(renewed);
    } finally {
      mango.stop();
    }
  });
});

describe('past the account device limit', () => {
  async function overTheLimit() {
    const world = createTestWorld();
    const others = await Promise.all(
      Array.from({ length: SUGGESTED_HOSTED_MAX_DEVICES.free }, (_, i) =>
        prepareDevice(`Phone ${i + 1}`),
      ),
    );
    // Trusting them registers them on the account before it starts.
    const prepared = await prepareDevice('Mango', others);
    const mango = await startDevice(world, prepared);
    return { world, prepared, mango };
  }

  test('stays unregistered, and the engine says why', async () => {
    const { world, mango } = await overTheLimit();
    expect(mango.getState().user).toEqual(SAM);
    expect(mango.getState().unregistered).toBe('device-limit');
    expect(listed(mango, deviceIdOf(mango))).toBe(false);

    // Logged out, there's nothing to register.
    await mango.logout();
    expect(mango.getState().unregistered).toBeNull();
    await login(world, mango);
    expect(mango.getState().unregistered).toBe('device-limit');
  });

  test('renaming this device goes through presence, though logged in', async () => {
    const { world, mango } = await overTheLimit();
    await mango.renameDevice(deviceIdOf(mango), 'Desk');
    expect(mango.getState().self.name).toBe('Desk');
    expect(world.server.debug.calls('UpdateDevice')).toBe(0);
    expect(world.server.debug.calls('UpdatePresence')).toBe(1);
  });
});

describe('logging out', () => {
  test('gives the browser a new name', async () => {
    const world = createTestWorld();
    const prepared = await prepareDevice('Mango');
    const mango = await startDevice(world, prepared, {
      makeName: () => 'Kiwi',
    });
    expect(mango.getState().self.name).toBe('Mango');

    await mango.logout();
    expect(mango.getState().self.name).toBe('Kiwi');
    expect(mango.getState().self.info.name).toBe('Kiwi');
    expect((await prepared.stored()).name).toBe('Kiwi');
  });

  test('with the stream away, it still leaves its clipboards, naming the last stream', async () => {
    const world = createTestWorld();
    const prepared = await prepareDevice('Mango');
    const net = { offline: false };
    const leftOn: string[] = [];
    const mango = await startDevice(world, prepared, {
      intercept: (next) => (req) => {
        if (req.method.name === 'LeaveClipboards' && !req.stream) {
          leftOn.push((req.message as LeaveClipboardsRequest).streamId);
        }
        return net.offline && req.method.name === 'Subscribe'
          ? Promise.reject(new ConnectError('Offline.', Code.Unavailable))
          : next(req);
      },
    });
    try {
      const id = await mango.startClipboard([]);
      const closed = closedOf(world);
      const [old] = world.server.debug.streams(prepared.deviceId);
      net.offline = true;
      world.server.debug.dropStream(old?.id ?? '');
      await vi.waitFor(() =>
        expect(mango.getState().connection).toBe('reconnecting'),
      );

      const out = mango.logout();
      // No stream opens within STREAM_OPEN_WAIT.
      await vi.waitFor(async () => {
        await world.clock.advance(STREAM_OPEN_WAIT);
        expect(mango.getState().user).toBeNull();
      });
      await out;
      expect(leftOn).toEqual([old?.id]);
      expect(closed.get(id)?.closeReason).toBe(
        Clipboard_CloseReason.OWNER_LEFT,
      );
      expect(mango.getState().clipboards).toEqual([]);
    } finally {
      mango.stop();
    }
  });

  test('a DeleteDevice that fails: logged out all the same, and the engine says which device stays on the account', async () => {
    const world = createTestWorld();
    const prepared = await prepareDevice('Mango');
    const macbook = await prepareDevice('Work MacBook');
    const mango = await startDevice(world, prepared, {
      intercept: (next) => (req) =>
        req.method.name === 'DeleteDevice'
          ? Promise.reject(new ConnectError('Dropped.', Code.Unavailable))
          : next(req),
    });
    const other = await startDevice(world, macbook);
    await vi.waitFor(() => expect(listed(other, prepared.deviceId)).toBe(true));
    expect(mango.getState().notRemoved).toBeNull();

    await mango.logout();
    expect(mango.getState().user).toBeNull();
    expect(deviceIdOf(mango)).not.toBe(prepared.deviceId);
    expect(mango.getState().notRemoved).toEqual({
      deviceId: prepared.deviceId,
      name: 'Mango',
    });
    expect(listed(other, prepared.deviceId)).toBe(true);

    // Logged in again, "My devices" shows it: the notice goes.
    await login(world, mango);
    expect(mango.getState().notRemoved).toBeNull();
  });
});
