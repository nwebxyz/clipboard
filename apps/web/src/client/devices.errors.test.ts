import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import { SUGGESTED_HOSTED_MAX_DEVICES } from '@clipboard/config';
import {
  type Clipboard,
  Clipboard_CloseReason,
  Clipboard_State,
  DeviceError_Reason,
  DeviceErrorSchema,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import { prepareDevice, startDevice } from '../mock/testing/devices.js';
import {
  createTestWorld,
  MOCK_LOGIN_DELAY_MS,
  SAM,
  type TestWorld,
} from '../mock/testing/world.js';
import { deviceIdOf } from './testing/joining.js';
import type { Engine } from './types.js';

/*
 * The device errors the client acts on (docs/devices.md, "Errors the client
 * acts on", "Renaming", "Logging in and out"): whichever call the API
 * refuses the device on, the tab makes a new identity and keeps its name;
 * past the device limit it stays unregistered and says why; a logout makes a
 * new name too, and says so when the old device couldn't be removed.
 */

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
    if (!armed.on || req.method.name !== method) return next(req);
    armed.on = false;
    return Promise.reject(err());
  };
  return { armed, intercept };
}

/** Records every closed clipboard the server publishes. */
function closedOf(world: TestWorld): Map<string, Clipboard> {
  const closed = new Map<string, Clipboard>();
  world.server.on('clipboard', (c) => {
    if (c.state === Clipboard_State.CLOSED) closed.set(c.id, c);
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

    armed.on = true;
    world.server.debug.dropStream(old?.id ?? '');
    await vi.waitFor(() => {
      expect(deviceIdOf(mango)).not.toBe(before);
      expect(mango.getState().connection).toBe('open');
    });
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

      armed.on = true;
      if (method === 'Subscribe') {
        const [old] = world.server.debug.streams(prepared.deviceId);
        world.server.debug.dropStream(old?.id ?? '');
      } else {
        await expect(mango.extend(id)).rejects.toThrow();
      }
      await vi.waitFor(() => {
        expect(deviceIdOf(mango)).not.toBe(prepared.deviceId);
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
