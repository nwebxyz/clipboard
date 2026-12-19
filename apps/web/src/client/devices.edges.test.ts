import { deviceIdFromSecret } from '@clipboard/crypto';
import { describe, expect, test, vi } from 'vitest';
import {
  prepareDevice,
  registerTrusted,
  startDevice,
} from '../mock/testing/devices';
import { createTestWorld, SAM } from '../mock/testing/world';
import type { DeviceStore } from './identity';
import { deviceIdOf } from './testing/joining';
import type { Engine } from './types';

/*
 * A logout that can't finish (docs/devices.md, "Logging in and out"): the
 * tab stays a registered device whose `self` is current, and trusts nothing
 * it shouldn't.
 */

/** Whether `other`'s "My devices" lists the device with this ID. */
const lists = (other: Engine, deviceId: string) =>
  other.getState().myDevices.some((d) => d.id === deviceId);

describe('logging out', () => {
  test('when the new device cannot be made: still logged in as the old one, and registered again', async () => {
    const world = createTestWorld();
    const macbook = await prepareDevice('Work MacBook');
    const mango = await prepareDevice('Mango', [macbook]);
    let failNext = false;
    const store: DeviceStore = {
      load: () => mango.store.load(),
      save: (d) => mango.store.save(d),
      update(fn) {
        if (!failNext) {
          return mango.store.update(fn);
        }
        failNext = false;
        return Promise.reject(new Error('The disk is full.'));
      },
    };
    await registerTrusted(world, store);
    const owner = await world.device({ user: SAM, name: 'Mango', store });
    const other = await startDevice(world, macbook);
    await vi.waitFor(() => expect(lists(other, mango.deviceId)).toBe(true));

    const created = world.server.debug.calls('CreateDevice');
    failNext = true;
    await expect(owner.logout()).rejects.toThrow('The disk is full.');
    expect(owner.getState().user).toEqual(SAM);
    expect(deviceIdOf(owner)).toBe(mango.deviceId);
    expect((await mango.stored()).trusted).toEqual([macbook.trusted]);
    // Its entry was deleted on the way: registered again.
    expect(world.server.debug.calls('DeleteDevice')).toBe(1);
    expect(world.server.debug.calls('CreateDevice')).toBe(created + 1);
    await vi.waitFor(() => expect(lists(other, mango.deviceId)).toBe(true));

    // Again: logged out, as a new device that trusts nothing.
    await owner.logout();
    expect(owner.getState().user).toBeNull();
    expect(deviceIdOf(owner)).not.toBe(mango.deviceId);
    expect((await mango.stored()).trusted).toEqual([]);
  });

  test('when the login provider fails: still logged in, as the new device, registered and trusting nothing', async () => {
    const world = createTestWorld();
    const macbook = await prepareDevice('Work MacBook');
    const mango = await prepareDevice('Mango', [macbook]);
    let failNext = false;
    const owner = await startDevice(world, mango, {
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
    const other = await startDevice(world, macbook);
    await vi.waitFor(() => expect(lists(other, mango.deviceId)).toBe(true));

    failNext = true;
    await expect(owner.logout()).rejects.toThrow('offline');
    expect(owner.getState().user).toEqual(SAM);
    const renewed = await mango.stored();
    const renewedId = await deviceIdFromSecret(renewed.secret);
    expect(renewedId).not.toBe(mango.deviceId);
    expect(deviceIdOf(owner)).toBe(renewedId);
    expect(renewed.trusted).toEqual([]);
    await vi.waitFor(() => {
      expect(lists(other, renewedId)).toBe(true);
      expect(lists(other, mango.deviceId)).toBe(false);
    });

    await owner.logout();
    expect(owner.getState().user).toBeNull();
  });
});
