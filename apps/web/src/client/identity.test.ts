import { bytesEqual, deviceIdFromSecret } from '@clipboard/crypto';
import type { TrustedDevice } from '@clipboard/protocol';
import { describe, expect, test, vi } from 'vitest';
import {
  type DeviceStore,
  type StoredDevice,
  createMemoryDeviceStore,
  loadIdentity,
} from './identity';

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

  test('a first run that stores its own device has created it', async () => {
    const identity = await loadIdentity(
      createMemoryDeviceStore(),
      () => 'Mango',
    );
    expect(identity.created).toBe(true);
  });

  test('a load that finds a device stored has not created it', async () => {
    const store = createMemoryDeviceStore();
    await loadIdentity(store, () => 'Mango');
    const again = await loadIdentity(store, () => 'Kiwi');
    expect(again.created).toBe(false);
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

  test('untrust of an unknown device ID changes nothing', async () => {
    const store = createMemoryDeviceStore();
    const identity = await loadIdentity(store, () => 'Mango');
    await identity.trust(trustedDevice(1));

    await identity.untrust(trustedDevice(3).deviceId);

    expect(identity.trusted).toEqual([trustedDevice(1)]);
    expect((await store.load())?.trusted).toEqual([trustedDevice(1)]);
  });

  test('reset with a name makes a new device with that name', async () => {
    const store = createMemoryDeviceStore();
    const identity = await loadIdentity(store, () => 'Mango');
    const before = identity.deviceId;
    await identity.reset('Lychee');
    expect(identity.deviceId).not.toBe(before);
    expect(identity.name).toBe('Lychee');
    expect((await store.load())?.name).toBe('Lychee');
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
      ...inner,
      update: async (fn) => {
        if (failing) {
          throw new Error('disk full');
        }
        return inner.update(fn);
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

describe('several tabs on one store', () => {
  // Two loadIdentity calls on one store stand in for two tabs.

  test('a tab’s rename does not bring back a device another tab untrusted', async () => {
    const store = createMemoryDeviceStore();
    const a = await loadIdentity(store, () => 'Mango');
    await a.trust(trustedDevice(1));
    const b = await loadIdentity(store, () => 'x');
    expect(b.trusted).toEqual([trustedDevice(1)]);

    await a.untrust(trustedDevice(1).deviceId);
    await b.rename('Kiwi');

    const reloaded = await loadIdentity(store, () => 'x');
    expect(reloaded.trusted).toEqual([]);
    expect(reloaded.name).toBe('Kiwi');
    // The tab that renamed now shows what is stored.
    expect(b.trusted).toEqual([]);
  });

  test('a tab’s rename does not undo another tab’s reset', async () => {
    const store = createMemoryDeviceStore();
    const a = await loadIdentity(store, () => 'Mango');
    const b = await loadIdentity(store, () => 'x');
    const oldId = a.deviceId;

    await a.reset();
    await b.rename('Kiwi');

    const reloaded = await loadIdentity(store, () => 'x');
    expect(reloaded.deviceId).toBe(a.deviceId);
    expect(reloaded.deviceId).not.toBe(oldId);
    expect(bytesEqual(reloaded.secret, a.secret)).toBe(true);
    expect(reloaded.signing.privateKey).toBe(a.signing.privateKey);
    expect(reloaded.name).toBe('Kiwi');
    // The tab that renamed follows the new device.
    expect(b.deviceId).toBe(a.deviceId);
    expect(bytesEqual(b.secret, a.secret)).toBe(true);
  });

  test('renameFrom renames while the stored device still has the name given', async () => {
    const store = createMemoryDeviceStore();
    const identity = await loadIdentity(store, () => 'Mango');

    await expect(
      identity.renameFrom(identity.secret, 'Mango', 'Plum'),
    ).resolves.toBe(true);
    expect(identity.name).toBe('Plum');
    expect((await store.load())?.name).toBe('Plum');
  });

  test('renameFrom keeps a name another tab gave meanwhile, and shows it', async () => {
    const store = createMemoryDeviceStore();
    const a = await loadIdentity(store, () => 'Mango');
    const b = await loadIdentity(store, () => 'x');

    await a.rename('Desk');
    await expect(b.renameFrom(b.secret, 'Mango', 'Plum')).resolves.toBe(false);
    expect(b.name).toBe('Desk');
    expect((await store.load())?.name).toBe('Desk');
  });

  test('renameFrom leaves another tab’s new device as it is, though it has the same name', async () => {
    const store = createMemoryDeviceStore();
    const a = await loadIdentity(store, () => 'Mango');
    const b = await loadIdentity(store, () => 'x');
    const sent = new Uint8Array(b.secret);

    await a.reset('Mango');
    await expect(b.renameFrom(sent, 'Mango', 'Plum')).resolves.toBe(false);
    expect(b.deviceId).toBe(a.deviceId);
    expect(b.name).toBe('Mango');
    expect((await store.load())?.name).toBe('Mango');
  });

  test('a trust added in one tab is not lost by a change in another', async () => {
    const store = createMemoryDeviceStore();
    const a = await loadIdentity(store, () => 'Mango');
    const b = await loadIdentity(store, () => 'x');

    await a.trust(trustedDevice(1));
    await b.rename('Kiwi');

    const reloaded = await loadIdentity(store, () => 'x');
    expect(reloaded.trusted).toEqual([trustedDevice(1)]);
    expect(reloaded.name).toBe('Kiwi');
  });

  test('two tabs trusting different devices keep both', async () => {
    const store = createMemoryDeviceStore();
    const a = await loadIdentity(store, () => 'Mango');
    const b = await loadIdentity(store, () => 'x');

    await a.trust(trustedDevice(1));
    await b.trust(trustedDevice(2));

    const reloaded = await loadIdentity(store, () => 'x');
    expect(reloaded.trusted).toEqual([trustedDevice(1), trustedDevice(2)]);
    expect(b.trusted).toEqual([trustedDevice(1), trustedDevice(2)]);
  });

  test('untrust removes a device that only another tab knows about, and keeps the rest', async () => {
    const store = createMemoryDeviceStore();
    const a = await loadIdentity(store, () => 'Mango');
    const b = await loadIdentity(store, () => 'x');
    await a.trust(trustedDevice(1));
    await a.trust(trustedDevice(2));
    expect(b.trusted).toEqual([]);

    await b.untrust(trustedDevice(1).deviceId);

    expect((await store.load())?.trusted).toEqual([trustedDevice(2)]);
    expect(b.trusted).toEqual([trustedDevice(2)]);
  });

  test('reset replaces the secret and key but keeps the name and drops the trusted list another tab changed', async () => {
    const store = createMemoryDeviceStore();
    const a = await loadIdentity(store, () => 'Mango');
    const b = await loadIdentity(store, () => 'x');
    const oldId = b.deviceId;

    await a.rename('Kiwi');
    await a.trust(trustedDevice(1));
    await b.reset();

    expect(b.deviceId).not.toBe(oldId);
    expect(b.name).toBe('Kiwi');
    expect(b.trusted).toEqual([]);
    const reloaded = await loadIdentity(store, () => 'x');
    expect(reloaded.deviceId).toBe(b.deviceId);
    expect(reloaded.name).toBe('Kiwi');
    expect(reloaded.trusted).toEqual([]);
  });

  test('resetFrom while the stored device is still the one sent: a new device, named as given, trusting nothing', async () => {
    const store = createMemoryDeviceStore();
    const a = await loadIdentity(store, () => 'Mango');
    await a.trust(trustedDevice(1));
    const oldId = a.deviceId;

    await expect(a.resetFrom(a.secret, 'Lychee')).resolves.toBe(true);
    expect(a.deviceId).not.toBe(oldId);
    expect(a.name).toBe('Lychee');
    expect(a.trusted).toEqual([]);
    const reloaded = await loadIdentity(store, () => 'x');
    expect(reloaded.deviceId).toBe(a.deviceId);
  });

  test('resetFrom after another tab made a new device: takes that one, and makes none', async () => {
    const store = createMemoryDeviceStore();
    const a = await loadIdentity(store, () => 'Mango');
    const b = await loadIdentity(store, () => 'x');
    const sent = new Uint8Array(b.secret);

    await a.reset('Lychee');
    // Tab b still shows the old device until it changes something.
    expect(bytesEqual(b.secret, sent)).toBe(true);
    await expect(b.resetFrom(sent, 'Kiwi')).resolves.toBe(false);
    expect(b.deviceId).toBe(a.deviceId);
    expect(bytesEqual(b.secret, a.secret)).toBe(true);
    expect(b.name).toBe('Lychee');
    const reloaded = await loadIdentity(store, () => 'x');
    expect(reloaded.deviceId).toBe(a.deviceId);
  });

  test('two first runs at once end with one stored device', async () => {
    const store = createMemoryDeviceStore();
    const [a, b] = await Promise.all([
      loadIdentity(store, () => 'Mango'),
      loadIdentity(store, () => 'Kiwi'),
    ]);

    expect(a.deviceId).toBe(b.deviceId);
    expect(a.name).toBe(b.name);
    expect(bytesEqual(a.secret, b.secret)).toBe(true);
    expect(a.signing.privateKey).toBe(b.signing.privateKey);

    const stored = (await store.load())!;
    expect(await deviceIdFromSecret(stored.secret)).toBe(a.deviceId);
    expect(stored.name).toBe(a.name);
    expect(stored.signing.privateKey).toBe(a.signing.privateKey);
  });

  test('two first runs at once: only the tab whose device was stored has created it', async () => {
    const store = createMemoryDeviceStore();
    const [a, b] = await Promise.all([
      loadIdentity(store, () => 'Mango'),
      loadIdentity(store, () => 'Kiwi'),
    ]);

    expect([a.created, b.created].filter(Boolean)).toHaveLength(1);
    // The one that created it drew the stored name.
    expect((await store.load())?.name).toBe(a.created ? 'Mango' : 'Kiwi');
  });

  test('a store emptied behind a tab’s back gets that tab’s device back on its next change', async () => {
    const inner = createMemoryDeviceStore();
    let emptied = false;
    const store: DeviceStore = {
      ...inner,
      update: (fn) => inner.update((current) => fn(emptied ? null : current)),
    };
    const identity = await loadIdentity(store, () => 'Mango');
    emptied = true;

    await identity.rename('Kiwi');

    expect(identity.name).toBe('Kiwi');
    expect((await inner.load())?.name).toBe('Kiwi');
    expect(await deviceIdFromSecret((await inner.load())!.secret)).toBe(
      identity.deviceId,
    );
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

  test('update gives fn null on an empty store, then stores and returns what fn returns', async () => {
    const seed = await loadIdentity(createMemoryDeviceStore(), () => 'Mango');
    const device: StoredDevice = {
      secret: new Uint8Array(seed.secret),
      signing: seed.signing,
      name: 'Mango',
      trusted: [],
    };
    const store = createMemoryDeviceStore();
    let seen: StoredDevice | null | undefined;

    const returned = await store.update((current) => {
      seen = current;
      return device;
    });

    expect(seen).toBeNull();
    expect(returned.name).toBe('Mango');
    expect(bytesEqual(returned.secret, seed.secret)).toBe(true);
    expect((await store.load())?.name).toBe('Mango');
  });

  test('update gives fn the stored device, and returns a copy of what it stored', async () => {
    const seed = await loadIdentity(createMemoryDeviceStore(), () => 'Mango');
    const store = createMemoryDeviceStore({
      secret: seed.secret,
      signing: seed.signing,
      name: 'Mango',
      trusted: [trustedDevice(1)],
    });

    const result = await store.update((current) => {
      expect(current?.name).toBe('Mango');
      expect(current?.trusted).toEqual([trustedDevice(1)]);
      return { ...current!, name: 'Kiwi' };
    });
    // Changing what update returned must not change what is stored.
    result.secret.fill(0);
    result.trusted.push(trustedDevice(2));

    const stored = (await store.load())!;
    expect(stored.name).toBe('Kiwi');
    expect(bytesEqual(stored.secret, seed.secret)).toBe(true);
    expect(stored.trusted).toEqual([trustedDevice(1)]);
  });

  test('update that throws stores nothing, even after changing what it was given', async () => {
    const seed = await loadIdentity(createMemoryDeviceStore(), () => 'Mango');
    const store = createMemoryDeviceStore({
      secret: seed.secret,
      signing: seed.signing,
      name: 'Mango',
      trusted: [trustedDevice(1)],
    });

    await expect(
      store.update((current) => {
        current!.secret.fill(0);
        current!.trusted.length = 0;
        current!.name = 'Changed';
        throw new Error('nope');
      }),
    ).rejects.toThrow('nope');

    const stored = (await store.load())!;
    expect(stored.name).toBe('Mango');
    expect(bytesEqual(stored.secret, seed.secret)).toBe(true);
    expect(stored.trusted).toEqual([trustedDevice(1)]);
  });
});
