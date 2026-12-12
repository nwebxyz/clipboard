import {
  deviceIdFromSecret,
  generateDeviceSecret,
  generateSigningKeyPair,
} from '@clipboard/crypto';
import type { TrustedDevice } from '@clipboard/protocol';
import {
  createMemoryDeviceStore,
  type DeviceStore,
  type StoredDevice,
} from '../../client/identity.js';
import type { Engine } from '../../client/types.js';
import { SAM } from '../user.js';
import type { DeviceOptions, TestWorld } from './world.js';

/*
 * For own-device tests: devices of one account whose identities the test
 * makes up front, so it knows their IDs and signing keys and can seed their
 * trusted lists before they start.
 */

export interface PreparedDevice {
  name: string;
  deviceId: string;
  signingPublicKey: Uint8Array;
  store: DeviceStore;
  /** The device as another device's trusted list holds it. */
  trusted: TrustedDevice;
  /** What the store holds now. */
  stored(): Promise<StoredDevice>;
}

/** A device identity, stored, not started. `trusts` seeds its trusted list. */
export async function prepareDevice(
  name: string,
  trusts: readonly PreparedDevice[] = [],
): Promise<PreparedDevice> {
  const secret = generateDeviceSecret();
  const signing = await generateSigningKeyPair();
  const deviceId = await deviceIdFromSecret(secret);
  const store = createMemoryDeviceStore({
    secret,
    signing,
    name,
    trusted: trusts.map((t) => t.trusted),
  });
  return {
    name,
    deviceId,
    signingPublicKey: signing.publicKey,
    store,
    trusted: { deviceId, signingPublicKey: signing.publicKey, name },
    async stored() {
      const d = await store.load();
      if (d === null) throw new Error('nothing stored');
      return d;
    },
  };
}

/** Makes `a` and `b` trust each other, before either starts. */
export async function trustEachOther(
  a: PreparedDevice,
  b: PreparedDevice,
): Promise<void> {
  await a.store.update((d) => ({ ...d!, trusted: [...d!.trusted, b.trusted] }));
  await b.store.update((d) => ({ ...d!, trusted: [...d!.trusted, a.trusted] }));
}

/** Starts a prepared device, logged in as Sam unless `o.user` says otherwise. */
export function startDevice(
  world: TestWorld,
  d: PreparedDevice,
  o: Partial<DeviceOptions> = {},
): Promise<Engine> {
  return world.device({ user: SAM, ...o, name: d.name, store: d.store });
}

/** Two of Sam's devices, Mango (owner) and Work MacBook, started. */
export async function ownDevices(
  world: TestWorld,
  o: { trusted: boolean; owner?: Partial<DeviceOptions> } = { trusted: false },
) {
  const mango = await prepareDevice('Mango');
  const macbook = await prepareDevice('Work MacBook');
  if (o.trusted) await trustEachOther(mango, macbook);
  const owner = await startDevice(world, mango, o.owner);
  const device = await startDevice(world, macbook);
  return { mango, macbook, owner, device };
}
