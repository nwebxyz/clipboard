import { create } from '@bufbuild/protobuf';
import { createClient, createRouterTransport } from '@connectrpc/connect';
import {
  deviceIdFromSecret,
  generateDeviceSecret,
  generateSigningKeyPair,
  toBase64Url,
} from '@clipboard/crypto';
import {
  AuthDeviceService,
  Device_KeyAlgorithm,
  DeviceInfo_Client,
  DeviceInfo_Os,
  DeviceInfo_Type,
  DeviceInfoSchema,
} from '@clipboard/proto-gen';
import type { TrustedDevice } from '@clipboard/protocol';
import {
  createMemoryDeviceStore,
  type DeviceStore,
  type StoredDevice,
} from '../../client/identity.js';
import type { Engine } from '../../client/types.js';
import { DEVICE_SECRET_HEADER } from '../server/callers.js';
import { SAM } from '../user.js';
import type { DeviceOptions, TestWorld } from './world.js';

/*
 * For own-device tests: devices of one account whose identities the test
 * makes up front, so it knows their IDs and signing keys and can seed their
 * trusted lists before they start.
 *
 * Devices that trust each other did so on an earlier visit, so both are on
 * the account: `startDevice` registers the prepared devices a device trusts
 * before it starts (a tab prunes a trusted device the account doesn't list).
 */

/** Every prepared device, by ID, so its trusters can register it. */
const prepared = new Map<string, PreparedDevice>();
/** The devices registered ahead in each world. */
const registered = new WeakMap<TestWorld, Set<string>>();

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
  const device: PreparedDevice = {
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
  prepared.set(deviceId, device);
  return device;
}

/** Registers a prepared device on Sam's account, as its own engine would. */
async function register(world: TestWorld, d: PreparedDevice): Promise<void> {
  const { secret, signing } = await d.stored();
  const token = world.server.users.add(SAM);
  const transport = createRouterTransport(world.server.register, {
    transport: {
      interceptors: [
        (next) => (req) => {
          req.header.set(DEVICE_SECRET_HEADER, toBase64Url(secret));
          req.header.set('authorization', `Bearer ${token}`);
          return next(req);
        },
      ],
    },
  });
  await createClient(AuthDeviceService, transport).createDevice({
    info: create(DeviceInfoSchema, {
      name: d.name,
      type: DeviceInfo_Type.DESKTOP,
      os: DeviceInfo_Os.MACOS,
      client: DeviceInfo_Client.CHROME,
    }),
    signingPublicKey: signing.publicKey,
    signingAlgorithm: Device_KeyAlgorithm.ED25519,
  });
}

/** Registers the prepared devices `store`'s device trusts, once per world. */
export async function registerTrusted(
  world: TestWorld,
  store: DeviceStore,
): Promise<void> {
  const done = registered.get(world) ?? new Set<string>();
  registered.set(world, done);
  for (const t of (await store.load())?.trusted ?? []) {
    const d = prepared.get(t.deviceId);
    if (d === undefined || done.has(d.deviceId)) continue;
    done.add(d.deviceId);
    await register(world, d);
  }
}

/** Makes `a` and `b` trust each other, before either starts. */
export async function trustEachOther(
  a: PreparedDevice,
  b: PreparedDevice,
): Promise<void> {
  await a.store.update((d) => ({ ...d!, trusted: [...d!.trusted, b.trusted] }));
  await b.store.update((d) => ({ ...d!, trusted: [...d!.trusted, a.trusted] }));
}

/**
 * Starts a prepared device, logged in as Sam unless `o.user` says otherwise,
 * once the devices it trusts are on the account.
 */
export async function startDevice(
  world: TestWorld,
  d: PreparedDevice,
  o: Partial<DeviceOptions> = {},
): Promise<Engine> {
  await registerTrusted(world, d.store);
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
