import {
  type SigningKeyPair,
  deviceIdFromSecret,
  generateDeviceSecret,
  generateSigningKeyPair,
} from '@clipboard/crypto';
import type { TrustedDevice } from '@clipboard/protocol';

/**
 * What this device keeps between visits. The secret and the signing key are
 * credentials: never log, stringify or send them.
 */
export interface StoredDevice {
  secret: Uint8Array;
  signing: SigningKeyPair;
  name: string;
  trusted: TrustedDevice[];
}

/** Where the one `StoredDevice` is kept. `load` gives null on the first run. */
export interface DeviceStore {
  load(): Promise<StoredDevice | null>;
  save(d: StoredDevice): Promise<void>;
}

function copyTrusted(d: TrustedDevice): TrustedDevice {
  return { ...d, signingPublicKey: new Uint8Array(d.signingPublicKey) };
}

/** A copy that shares no bytes with `d`. The private key is an opaque handle, so it is shared. */
function copyDevice(d: StoredDevice): StoredDevice {
  return {
    secret: new Uint8Array(d.secret),
    signing: {
      privateKey: d.signing.privateKey,
      publicKey: new Uint8Array(d.signing.publicKey),
    },
    name: d.name,
    trusted: d.trusted.map(copyTrusted),
  };
}

/**
 * A store that lives as long as the page. It keeps copies in and hands copies
 * out, so a caller can't change what is stored by holding on to a reference.
 */
export function createMemoryDeviceStore(initial?: StoredDevice): DeviceStore {
  let stored = initial && copyDevice(initial);
  return {
    load: () => Promise.resolve(stored ? copyDevice(stored) : null),
    save(d) {
      stored = copyDevice(d);
      return Promise.resolve();
    },
  };
}

/**
 * This device. The getters always show the latest state: each change below is
 * saved through the store first and shown only once the save succeeded, so a
 * rejected change leaves the identity as it was. Changes run one after another.
 * Don't change the bytes the getters return.
 */
export interface Identity {
  readonly deviceId: string;
  readonly secret: Uint8Array;
  readonly signing: SigningKeyPair;
  readonly name: string;
  readonly trusted: readonly TrustedDevice[];
  rename(name: string): Promise<void>;
  /** Adds `d` to the trusted list, replacing any entry with the same device ID. */
  trust(d: TrustedDevice): Promise<void>;
  /** Does nothing for a device ID that isn't trusted. */
  untrust(deviceId: string): Promise<void>;
  /** A new secret, signing key and device ID. Keeps the name, clears `trusted`. */
  reset(): Promise<void>;
}

interface State {
  deviceId: string;
  device: StoredDevice;
}

/**
 * Loads the stored device, or on the first run makes and saves a new one
 * named by `makeName`.
 */
export async function loadIdentity(
  store: DeviceStore,
  makeName: () => string,
): Promise<Identity> {
  let device = await store.load();
  if (device === null) {
    device = {
      secret: generateDeviceSecret(),
      signing: await generateSigningKeyPair(),
      name: makeName(),
      trusted: [],
    };
    await store.save(device);
  }
  let state: State = {
    deviceId: await deviceIdFromSecret(device.secret),
    device,
  };

  let queue: Promise<unknown> = Promise.resolve();
  /** Saves the state `build` returns, then makes it current. Returning the same state saves nothing. */
  function change(build: (s: State) => State | Promise<State>): Promise<void> {
    const run = queue.then(async () => {
      const next = await build(state);
      if (next === state) return;
      await store.save(next.device);
      state = next;
    });
    queue = run.catch(() => undefined);
    return run;
  }

  return {
    get deviceId() {
      return state.deviceId;
    },
    get secret() {
      return state.device.secret;
    },
    get signing() {
      return state.device.signing;
    },
    get name() {
      return state.device.name;
    },
    get trusted() {
      return state.device.trusted;
    },
    rename: (name) => change((s) => ({ ...s, device: { ...s.device, name } })),
    trust: (d) =>
      change((s) => ({
        ...s,
        device: {
          ...s.device,
          trusted: [
            ...s.device.trusted.filter((t) => t.deviceId !== d.deviceId),
            copyTrusted(d),
          ],
        },
      })),
    untrust: (deviceId) =>
      change((s) => {
        const trusted = s.device.trusted.filter((t) => t.deviceId !== deviceId);
        if (trusted.length === s.device.trusted.length) return s;
        return { ...s, device: { ...s.device, trusted } };
      }),
    reset: () =>
      change(async (s) => {
        const secret = generateDeviceSecret();
        return {
          deviceId: await deviceIdFromSecret(secret),
          device: {
            secret,
            signing: await generateSigningKeyPair(),
            name: s.device.name,
            trusted: [],
          },
        };
      }),
  };
}
