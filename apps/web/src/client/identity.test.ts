import { bytesEqual, deviceIdFromSecret } from '@clipboard/crypto';
import type { TrustedDevice } from '@clipboard/protocol';
import { describe, expect, test, vi } from 'vitest';
import {
  type DeviceStore,
  type StoredDevice,
  createMemoryDeviceStore,
  loadIdentity,
} from './identity.js';

function trustedDevice(
  n: number,
  name = `Device ${n}`,
  keyByte = n,
): TrustedDevice {
  return {
    deviceId: String.fromCharCode(96 + n).repeat(26),
    signingPublicKey: new Uint8Array(32).fill(keyByte),
    name,
  };
}

describe('loadIdentity', () => {
  test('creates and saves a device on first run, named by makeName', async () => {
    const store = createMemoryDeviceStore();
    const identity = await loadIdentity(store, () => 'Mango');

    expect(identity.name).toBe('Mango');
    expect(identity.trusted).toEqual([]);
    expect(identity.secret).toHaveLength(32);
    expect(identity.signing.publicKey).toHaveLength(32);
    expect(identity.deviceId).toBe(await deviceIdFromSecret(identity.secret));

    const saved = await store.load();
    expect(saved?.name).toBe('Mango');
    expect(bytesEqual(saved!.secret, identity.secret)).toBe(true);
    expect(saved!.signing.privateKey).toBe(identity.signing.privateKey);
  });

  test('loading twice from one store gives the same device and name', async () => {
    const store = createMemoryDeviceStore();
    const makeName = vi.fn(() => 'Mango');
    const first = await loadIdentity(store, makeName);
    const second = await loadIdentity(store, () => 'Kiwi');

    expect(second.deviceId).toBe(first.deviceId);
    expect(second.name).toBe('Mango');
    expect(bytesEqual(second.secret, first.secret)).toBe(true);
    expect(second.signing.privateKey).toBe(first.signing.privateKey);
    expect(makeName).toHaveBeenCalledTimes(1);
  });

  test('does not call makeName when a device is stored', async () => {
    const seed = await loadIdentity(createMemoryDeviceStore(), () => 'Mango');
    const store = createMemoryDeviceStore({
      secret: seed.secret,
      signing: seed.signing,
      name: 'Lychee',
      trusted: [],
    });
    const makeName = vi.fn(() => 'Kiwi');
    const identity = await loadIdentity(store, makeName);

    expect(identity.name).toBe('Lychee');
    expect(identity.deviceId).toBe(seed.deviceId);
    expect(makeName).not.toHaveBeenCalled();
  });

  test('two first runs make two different devices', async () => {
    const a = await loadIdentity(createMemoryDeviceStore(), () => 'Mango');
    const b = await loadIdentity(createMemoryDeviceStore(), () => 'Mango');
    expect(a.deviceId).not.toBe(b.deviceId);
  });
});

describe('Identity', () => {
  test('rename saves the name and updates the getter', async () => {
    const store = createMemoryDeviceStore();
    const identity = await loadIdentity(store, () => 'Mango');
    await identity.rename('Kiwi');

    expect(identity.name).toBe('Kiwi');
    expect((await store.load())?.name).toBe('Kiwi');
    expect((await loadIdentity(store, () => 'x')).name).toBe('Kiwi');
  });

  test('trust, then a reload keeps the trusted device', async () => {
    const store = createMemoryDeviceStore();
    const identity = await loadIdentity(store, () => 'Mango');
    const phone = trustedDevice(1, 'Sam’s iPhone');
    await identity.trust(phone);

    expect(identity.trusted).toEqual([phone]);

    const reloaded = await loadIdentity(store, () => 'x');
    expect(reloaded.trusted).toEqual([phone]);
    expect(reloaded.trusted[0]!.signingPublicKey).toBeInstanceOf(Uint8Array);
  });

  test('trusting a device that is already trusted replaces its entry', async () => {
    const store = createMemoryDeviceStore();
    const identity = await loadIdentity(store, () => 'Mango');
    const other = trustedDevice(2);
    await identity.trust(trustedDevice(1, 'Old name', 1));
    await identity.trust(other);
    await identity.trust(trustedDevice(1, 'New name', 9));

    expect(identity.trusted).toHaveLength(2);
    const replaced = identity.trusted.filter(
      (t) => t.deviceId === trustedDevice(1).deviceId,
    );
    expect(replaced).toEqual([trustedDevice(1, 'New name', 9)]);
    expect(identity.trusted).toContainEqual(other);
    expect((await loadIdentity(store, () => 'x')).trusted).toHaveLength(2);
  });

  test('trust keeps its own copy of the key', async () => {
    const identity = await loadIdentity(createMemoryDeviceStore(), () => 'M');
    const device = trustedDevice(1);
    await identity.trust(device);
    device.signingPublicKey.fill(0xff);

    expect(identity.trusted[0]!.signingPublicKey[0]).toBe(1);
  });

  test('untrust removes the device and saves', async () => {
    const store = createMemoryDeviceStore();
    const identity = await loadIdentity(store, () => 'Mango');
    await identity.trust(trustedDevice(1));
    await identity.trust(trustedDevice(2));
    await identity.untrust(trustedDevice(1).deviceId);

    expect(identity.trusted).toEqual([trustedDevice(2)]);
    expect((await loadIdentity(store, () => 'x')).trusted).toEqual([
      trustedDevice(2),
    ]);
  });

  test('untrust of an unknown device ID changes nothing and saves nothing', async () => {
    const inner = createMemoryDeviceStore();
    const save = vi.fn((d: StoredDevice) => inner.save(d));
    const store: DeviceStore = { load: () => inner.load(), save };
    const identity = await loadIdentity(store, () => 'Mango');
    await identity.trust(trustedDevice(1));
    save.mockClear();

    await identity.untrust(trustedDevice(3).deviceId);

    expect(identity.trusted).toEqual([trustedDevice(1)]);
    expect(save).not.toHaveBeenCalled();
  });

  test('reset makes a new device, keeps the name and clears trusted', async () => {
    const store = createMemoryDeviceStore();
    const identity = await loadIdentity(store, () => 'Mango');
    await identity.rename('Kiwi');
    await identity.trust(trustedDevice(1));
    const before = {
      deviceId: identity.deviceId,
      secret: identity.secret,
      privateKey: identity.signing.privateKey,
      publicKey: identity.signing.publicKey,
    };

    await identity.reset();

    expect(identity.deviceId).not.toBe(before.deviceId);
    expect(identity.deviceId).toBe(await deviceIdFromSecret(identity.secret));
    expect(bytesEqual(identity.secret, before.secret)).toBe(false);
    expect(identity.signing.privateKey).not.toBe(before.privateKey);
    expect(bytesEqual(identity.signing.publicKey, before.publicKey)).toBe(
      false,
    );
    expect(identity.name).toBe('Kiwi');
    expect(identity.trusted).toEqual([]);

    const reloaded = await loadIdentity(store, () => 'x');
    expect(reloaded.deviceId).toBe(identity.deviceId);
    expect(reloaded.name).toBe('Kiwi');
    expect(reloaded.trusted).toEqual([]);
  });

  test('a save that fails rejects and leaves the identity as it was', async () => {
    const inner = createMemoryDeviceStore();
    let failing = false;
    const store: DeviceStore = {
      load: () => inner.load(),
      save: async (d) => {
        if (failing) throw new Error('disk full');
        await inner.save(d);
      },
    };
    const identity = await loadIdentity(store, () => 'Mango');
    const deviceId = identity.deviceId;
    failing = true;

    await expect(identity.rename('Kiwi')).rejects.toThrow('disk full');
    await expect(identity.trust(trustedDevice(1))).rejects.toThrow('disk full');
    await expect(identity.reset()).rejects.toThrow('disk full');
    expect(identity.name).toBe('Mango');
    expect(identity.trusted).toEqual([]);
    expect(identity.deviceId).toBe(deviceId);

    // A failed change does not block the next one.
    failing = false;
    await identity.rename('Kiwi');
    expect(identity.name).toBe('Kiwi');
  });

  test('changes made without waiting for each other are all kept', async () => {
    const store = createMemoryDeviceStore();
    const identity = await loadIdentity(store, () => 'Mango');
    await Promise.all([
      identity.trust(trustedDevice(1)),
      identity.trust(trustedDevice(2)),
      identity.rename('Kiwi'),
      identity.untrust(trustedDevice(1).deviceId),
      identity.trust(trustedDevice(3)),
    ]);

    expect(identity.name).toBe('Kiwi');
    expect(identity.trusted).toEqual([trustedDevice(2), trustedDevice(3)]);
    const saved = await store.load();
    expect(saved?.name).toBe('Kiwi');
    expect(saved?.trusted).toEqual([trustedDevice(2), trustedDevice(3)]);
  });
});

describe('createMemoryDeviceStore', () => {
  test('starts empty', async () => {
    expect(await createMemoryDeviceStore().load()).toBeNull();
  });

  test('keeps copies, so callers cannot change what is stored', async () => {
    const store = createMemoryDeviceStore();
    const identity = await loadIdentity(store, () => 'Mango');
    const secret = new Uint8Array(identity.secret);

    const loaded = (await store.load())!;
    loaded.secret.fill(0);
    loaded.name = 'Changed';
    loaded.trusted.push(trustedDevice(1));
    loaded.signing.publicKey.fill(0);

    const again = (await store.load())!;
    expect(bytesEqual(again.secret, secret)).toBe(true);
    expect(again.name).toBe('Mango');
    expect(again.trusted).toEqual([]);
    expect(
      bytesEqual(again.signing.publicKey, identity.signing.publicKey),
    ).toBe(true);
  });

  test('copies what it is given, initial value and saves alike', async () => {
    const seed = await loadIdentity(createMemoryDeviceStore(), () => 'Mango');
    const device: StoredDevice = {
      secret: new Uint8Array(seed.secret),
      signing: {
        privateKey: seed.signing.privateKey,
        publicKey: new Uint8Array(seed.signing.publicKey),
      },
      name: 'Mango',
      trusted: [trustedDevice(1)],
    };
    const store = createMemoryDeviceStore(device);
    device.secret.fill(0);
    device.trusted[0]!.signingPublicKey.fill(0xff);
    device.trusted.length = 0;

    const first = (await store.load())!;
    expect(bytesEqual(first.secret, seed.secret)).toBe(true);
    expect(first.trusted).toEqual([trustedDevice(1)]);

    const next: StoredDevice = { ...first, name: 'Kiwi', trusted: [] };
    await store.save(next);
    next.name = 'Changed';
    next.secret.fill(0);
    const second = (await store.load())!;
    expect(second.name).toBe('Kiwi');
    expect(bytesEqual(second.secret, seed.secret)).toBe(true);
  });
});
