import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import { FRUIT_NAMES } from '@clipboard/protocol';
import { describe, expect, test, vi } from 'vitest';
import { prepareDevice, startDevice } from '../mock/testing/devices';
import {
  createTestWorld,
  reconnected,
  SAM,
  streamLasts,
  type TestWorld,
} from '../mock/testing/world';
import { createMemoryDeviceStore } from './identity';
import type { Login } from './login';
import { deviceIdOf } from './testing/joining';
import type { Engine } from './types';

/*
 * A new device's name (docs/devices.md, "A new device's name"): a name just
 * drawn, on the first run or for the new device a logout makes, is checked
 * once, on the first presence event, against "On this network" and "My
 * devices"; a taken one is replaced, saved, and sent (UpdatePresence, or
 * UpdateDevice for a registered device). A name the person typed, or one
 * stored before, is never changed.
 */

/** Takes 'Plum' for a name that's taken, and records what it was asked. */
function plumWhenTaken() {
  const seen: { drawn: string; taken: string[] }[] = [];
  const uniqueName = (drawn: string, taken: readonly string[]) => {
    seen.push({ drawn, taken: [...taken] });
    return taken.includes(drawn) ? 'Plum' : drawn;
  };
  return { seen, uniqueName };
}

const nearbyNames = (e: Engine) => e.getState().nearby.map((d) => d.info?.name);

const listedName = (e: Engine, deviceId: string) =>
  e.getState().myDevices.find((d) => d.id === deviceId)?.info?.name;

/** Refuses the next call of `method` as rate limited, once `armed.on`. */
function rateLimitOnce(method: string) {
  const armed = { on: true };
  const intercept: Interceptor = (next) => (req) => {
    if (!armed.on || req.method.name !== method) {
      return next(req);
    }
    armed.on = false;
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

describe('a first run', () => {
  test('a name a device on this network has: another, saved, shown, and sent with UpdatePresence', async () => {
    const world = createTestWorld();
    const kiwi = await world.device({ name: 'Kiwi' });
    const store = createMemoryDeviceStore();
    const { seen, uniqueName } = plumWhenTaken();
    const page = await world.device({ name: 'Kiwi', store, uniqueName });

    await vi.waitFor(() => expect(page.getState().self.name).toBe('Plum'));
    expect(seen).toEqual([{ drawn: 'Kiwi', taken: ['Kiwi'] }]);
    expect(page.getState().self.info.name).toBe('Plum');
    expect((await store.load())?.name).toBe('Plum');
    await vi.waitFor(() => expect(nearbyNames(kiwi)).toEqual(['Plum']));
    expect(world.server.debug.calls('UpdatePresence')).toBe(1);
  });

  test('a name nobody has: kept, and nothing sent', async () => {
    const world = createTestWorld();
    await world.device({ name: 'Kiwi' });
    const { seen, uniqueName } = plumWhenTaken();
    const page = await world.device({ name: 'Mango', uniqueName });

    await vi.waitFor(() =>
      expect(seen).toEqual([{ drawn: 'Mango', taken: ['Kiwi'] }]),
    );
    expect(page.getState().self.name).toBe('Mango');
    expect(world.server.debug.calls('UpdatePresence')).toBe(0);
  });

  test('with the real draw: a name nobody on the network has', async () => {
    const world = createTestWorld();
    await world.device({ name: 'Kiwi' });
    const page = await world.device({ name: 'Kiwi' });

    await vi.waitFor(() => expect(page.getState().self.name).not.toBe('Kiwi'));
    const [fruit, number] = page.getState().self.name.split(' ');
    expect(FRUIT_NAMES).toContain(fruit);
    if (number !== undefined) {
      expect(number).toMatch(/^\d{1,3}$/);
    }
  });

  test('logged in: a name in My devices is taken, this device’s own entry is not, and the new name goes through UpdateDevice', async () => {
    const world = createTestWorld();
    const phone = await startDevice(world, await prepareDevice('Kiwi'));
    const { seen, uniqueName } = plumWhenTaken();
    // Logged in on its first run (the browser kept its login): registered
    // before its stream opens, so My devices lists it too.
    const page = await world.device({ name: 'Kiwi', user: SAM, uniqueName });

    await vi.waitFor(() => expect(page.getState().self.name).toBe('Plum'));
    expect(seen).toEqual([{ drawn: 'Kiwi', taken: ['Kiwi'] }]);
    await vi.waitFor(() =>
      expect(listedName(phone, deviceIdOf(page))).toBe('Plum'),
    );
    expect(world.server.debug.calls('UpdateDevice')).toBe(1);
    expect(world.server.debug.calls('UpdatePresence')).toBe(0);
  });

  test('only the first presence event: a device that comes later with the same name changes nothing here', async () => {
    const world = createTestWorld();
    const first = plumWhenTaken();
    const page = await world.device({
      name: 'Mango',
      uniqueName: first.uniqueName,
    });
    await vi.waitFor(() => expect(first.seen).toHaveLength(1));

    const later = plumWhenTaken();
    const newcomer = await world.device({
      name: 'Mango',
      uniqueName: later.uniqueName,
    });
    // The newcomer drew it last: it takes another.
    await vi.waitFor(() => expect(newcomer.getState().self.name).toBe('Plum'));
    await vi.waitFor(() => expect(nearbyNames(page)).toEqual(['Plum']));
    expect(first.seen).toHaveLength(1);
    expect(page.getState().self.name).toBe('Mango');
  });

  test('a name the person typed before the check is kept', async () => {
    const world = createTestWorld();
    const kiwi = await world.device({ name: 'Kiwi' });
    // The stream waits until the person has renamed this device.
    let open!: () => void;
    const renamed = new Promise<void>((resolve) => (open = resolve));
    const intercept: Interceptor = (next) => async (req) => {
      if (req.method.name === 'Subscribe') {
        await renamed;
      }
      return next(req);
    };
    const { uniqueName } = plumWhenTaken();
    const page = await world.device({
      name: 'Kiwi',
      uniqueName,
      intercept,
      start: false,
    });
    const started = page.start();
    await vi.waitFor(() => expect(deviceIdOf(page)).not.toBe(''));
    await page.renameDevice(deviceIdOf(page), 'Desk');
    open();
    await started;

    await vi.waitFor(() => expect(nearbyNames(page)).toEqual(['Kiwi']));
    await vi.waitFor(() => expect(nearbyNames(kiwi)).toHaveLength(1));
    expect(page.getState().self.name).toBe('Desk');
    // The person's own rename only.
    expect(world.server.debug.calls('UpdatePresence')).toBe(1);
  });

  test('a name another tab gave meanwhile is kept, and shown', async () => {
    const world = createTestWorld();
    await world.device({ name: 'Kiwi' });
    const store = createMemoryDeviceStore();
    // Tab A's stream waits until tab B has renamed the device.
    let open!: () => void;
    const renamed = new Promise<void>((resolve) => (open = resolve));
    const intercept: Interceptor = (next) => async (req) => {
      if (req.method.name === 'Subscribe') {
        await renamed;
      }
      return next(req);
    };
    const { uniqueName } = plumWhenTaken();
    const tabA = await world.device({
      name: 'Kiwi',
      store,
      uniqueName,
      intercept,
      start: false,
    });
    const started = tabA.start();
    await vi.waitFor(() => expect(deviceIdOf(tabA)).not.toBe(''));
    const tabB = await world.device({ name: 'Lychee', store });
    await tabB.renameDevice(deviceIdOf(tabB), 'Desk');
    open();
    await started;

    await vi.waitFor(() => expect(tabA.getState().self.name).toBe('Desk'));
    expect((await store.load())?.name).toBe('Desk');
  });

  test('a device stored before keeps its name, though it is taken', async () => {
    const world = createTestWorld();
    await world.device({ name: 'Kiwi' });
    const { seen, uniqueName } = plumWhenTaken();
    const page = await startDevice(world, await prepareDevice('Kiwi'), {
      user: undefined,
      uniqueName,
    });

    await vi.waitFor(() => expect(nearbyNames(page)).toEqual(['Kiwi']));
    expect(seen).toEqual([]);
    expect(page.getState().self.name).toBe('Kiwi');
  });

  test('a tab that takes the device another tab made does not check its name', async () => {
    const world = createTestWorld();
    await world.device({ name: 'Kiwi' });
    const store = createMemoryDeviceStore();
    const a = plumWhenTaken();
    const b = plumWhenTaken();
    const tabA = await world.device({
      name: 'Kiwi',
      store,
      uniqueName: a.uniqueName,
    });
    const tabB = await world.device({
      name: 'Lychee',
      store,
      uniqueName: b.uniqueName,
    });

    await vi.waitFor(() => expect(tabA.getState().self.name).toBe('Plum'));
    await vi.waitFor(() => expect(nearbyNames(tabB)).toEqual(['Kiwi']));
    expect(b.seen).toEqual([]);
    expect(world.server.debug.calls('UpdatePresence')).toBe(1);
  });

  test('a new name UpdatePresence could not send (rate limited) goes with the next stream', async () => {
    const world = createTestWorld();
    const kiwi = await world.device({ name: 'Kiwi' });
    const { armed, intercept } = rateLimitOnce('UpdatePresence');
    const { uniqueName } = plumWhenTaken();
    const page = await world.device({ name: 'Kiwi', uniqueName, intercept });

    await vi.waitFor(() => expect(page.getState().self.name).toBe('Plum'));
    await vi.waitFor(() => expect(armed.on).toBe(false));
    await vi.waitFor(() => expect(nearbyNames(kiwi)).toEqual(['Kiwi']));

    await reconnect(world, page);
    await vi.waitFor(() => expect(nearbyNames(kiwi)).toEqual(['Plum']));
    expect(world.server.debug.calls('UpdatePresence')).toBe(0);
  });

  test('registered, a new name UpdateDevice could not send (rate limited) goes again on the next reconnect', async () => {
    const world = createTestWorld();
    const phone = await startDevice(world, await prepareDevice('Kiwi'));
    const { armed, intercept } = rateLimitOnce('UpdateDevice');
    const { uniqueName } = plumWhenTaken();
    const page = await world.device({
      name: 'Kiwi',
      user: SAM,
      uniqueName,
      intercept,
    });

    await vi.waitFor(() => expect(page.getState().self.name).toBe('Plum'));
    await vi.waitFor(() => expect(armed.on).toBe(false));
    expect(world.server.debug.calls('UpdateDevice')).toBe(0);

    await reconnect(world, page);
    await vi.waitFor(() =>
      expect(listedName(phone, deviceIdOf(page))).toBe('Plum'),
    );
    expect(world.server.debug.calls('UpdateDevice')).toBe(1);
    // Sent: nothing goes on the next one.
    await reconnect(world, page);
    expect(world.server.debug.calls('UpdateDevice')).toBe(1);
  });

  test('a new name UpdateDevice could not send is not sent again once the device is off the account', async () => {
    const world = createTestWorld();
    const phone = await startDevice(world, await prepareDevice('Kiwi'));
    let tries = 0;
    const intercept: Interceptor = (next) => (req) => {
      if (req.method.name !== 'UpdateDevice') {
        return next(req);
      }
      tries++;
      return Promise.reject(
        new ConnectError('Too many calls.', Code.ResourceExhausted),
      );
    };
    const { uniqueName } = plumWhenTaken();
    const page = await world.device({
      name: 'Kiwi',
      user: SAM,
      uniqueName,
      intercept,
    });
    await vi.waitFor(() => expect(page.getState().self.name).toBe('Plum'));
    await vi.waitFor(() => expect(tries).toBe(1));

    // Removed from the account elsewhere: its stream carries its name now.
    await phone.removeDevice(deviceIdOf(page));
    await vi.waitFor(() =>
      expect(listedName(page, deviceIdOf(page))).toBeUndefined(),
    );
    await reconnect(world, page);
    await reconnect(world, page);
    expect(tries).toBe(1);
  });
});

describe('the new device a logout makes', () => {
  test('its drawn name is checked against this network, and sent with UpdatePresence', async () => {
    const world = createTestWorld();
    const kiwi = await world.device({ name: 'Kiwi' });
    const prepared = await prepareDevice('Mango');
    const { seen, uniqueName } = plumWhenTaken();
    const page = await startDevice(world, prepared, {
      makeName: () => 'Kiwi',
      uniqueName,
    });

    await page.logout();
    await vi.waitFor(() => expect(page.getState().self.name).toBe('Plum'));
    expect(seen).toEqual([{ drawn: 'Kiwi', taken: ['Kiwi'] }]);
    expect((await prepared.stored()).name).toBe('Plum');
    await vi.waitFor(() => expect(nearbyNames(kiwi)).toEqual(['Plum']));
    expect(world.server.debug.calls('UpdatePresence')).toBe(1);
    expect(world.server.debug.calls('UpdateDevice')).toBe(0);
  });

  test('still logged in after a sign-out that failed: registered, the new name goes through UpdateDevice', async () => {
    const world = createTestWorld();
    const phone = await startDevice(world, await prepareDevice('Kiwi'));
    let failNext = false;
    const { seen, uniqueName } = plumWhenTaken();
    const page = await startDevice(world, await prepareDevice('Mango'), {
      makeName: () => 'Kiwi',
      uniqueName,
      wrapLogin: (login) => ({
        ...login,
        logout() {
          if (!failNext) {
            return login.logout();
          }
          failNext = false;
          return Promise.reject(new Error('The login provider is offline.'));
        },
      }),
    });

    failNext = true;
    await expect(page.logout()).rejects.toThrow('offline');
    expect(page.getState().user).toEqual(SAM);
    await vi.waitFor(() => expect(page.getState().self.name).toBe('Plum'));
    expect(seen).toEqual([{ drawn: 'Kiwi', taken: ['Kiwi'] }]);
    await vi.waitFor(() =>
      expect(listedName(phone, deviceIdOf(page))).toBe('Plum'),
    );
    expect(world.server.debug.calls('UpdateDevice')).toBe(1);
    expect(world.server.debug.calls('UpdatePresence')).toBe(0);
  });

  test('logged out elsewhere, the tab that makes the new device checks its name', async () => {
    const world = createTestWorld();
    await world.device({ name: 'Kiwi' });
    let login!: Login;
    const { seen, uniqueName } = plumWhenTaken();
    const page = await startDevice(world, await prepareDevice('Mango'), {
      makeName: () => 'Kiwi',
      uniqueName,
      wrapLogin: (l) => (login = l),
    });

    // Not this tab's own logout: the login provider's, say.
    await login.logout();
    await vi.waitFor(() => expect(page.getState().user).toBeNull());
    await vi.waitFor(() => expect(page.getState().self.name).toBe('Plum'));
    expect(seen).toEqual([{ drawn: 'Kiwi', taken: ['Kiwi'] }]);
  });
});
