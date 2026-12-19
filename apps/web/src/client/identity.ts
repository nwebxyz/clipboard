import {
  type SigningKeyPair,
  bytesEqual,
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

/**
 * Where the one `StoredDevice` is kept. `load` gives null on the first run.
 *
 * Several tabs share one store, so a change must never be written back from a
 * tab's own copy: that would undo what another tab changed since. Use `update`.
 */
export interface DeviceStore {
  load(): Promise<StoredDevice | null>;
  /** Replaces the stored device outright. */
  save(d: StoredDevice): Promise<void>;
  /**
   * Replaces the stored device with what `fn` makes of it, as one step:
   * nothing else, in this tab or another, reads or writes the device between
   * `fn`'s input and its result. `fn` gets the stored device (null on the first
   * run) and must be synchronous, so do any async work before calling. If `fn`
   * throws, nothing is stored and this rejects with that error. Resolves with
   * the device that was stored.
   */
  update(
    fn: (current: StoredDevice | null) => StoredDevice,
  ): Promise<StoredDevice>;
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
    // `fn` is synchronous, so nothing else runs while it works.
    async update(fn) {
      stored = copyDevice(fn(stored ? copyDevice(stored) : null));
      return copyDevice(stored);
    },
  };
}

/**
 * This device. Each change below is applied to the device in the store, not to
 * this tab's copy of it, so it never undoes a change another tab made. Once it
 * is stored, the getters show the stored device, other tabs' changes included
 * (a reset in another tab changes `deviceId` and `secret` here too). A rejected
 * change leaves the identity as it was. Changes run one after another. Don't
 * change the bytes the getters return.
 */
export interface Identity {
  readonly deviceId: string;
  readonly secret: Uint8Array;
  readonly signing: SigningKeyPair;
  readonly name: string;
  readonly trusted: readonly TrustedDevice[];
  /**
   * This load made the stored device: the first run, and no other tab made
   * one first. Its name is the one `makeName` just drew.
   */
  readonly created: boolean;
  rename(name: string): Promise<void>;
  /**
   * `rename`, unless the stored device is no longer the one whose secret is
   * `sent`, or its name is no longer `from` (renamed, or made anew, here or
   * in another tab): then shows the stored one, as it is. Resolves whether
   * it renamed. For a name that was drawn, never one the person typed.
   */
  renameFrom(sent: Uint8Array, from: string, name: string): Promise<boolean>;
  /** Adds `d` to the trusted list, replacing any entry with the same device ID. */
  trust(d: TrustedDevice): Promise<void>;
  /** Does nothing for a device ID that isn't trusted. */
  untrust(deviceId: string): Promise<void>;
  /**
   * A new secret, signing key and device ID, and clears `trusted`. Keeps the
   * name unless given a new one.
   */
  reset(name?: string): Promise<void>;
  /**
   * `reset`, unless the stored device is no longer the one whose secret is
   * `sent` (another tab made a new one already): then shows the stored one,
   * as it is. Resolves whether it made a new one.
   */
  resetFrom(sent: Uint8Array, name?: string): Promise<boolean>;
}

interface State {
  deviceId: string;
  device: StoredDevice;
}

async function stateOf(device: StoredDevice): Promise<State> {
  return { deviceId: await deviceIdFromSecret(device.secret), device };
}

/**
 * Loads the stored device, or on the first run makes and saves a new one
 * named by `makeName` (`created`). If another tab made its device first,
 * uses that one.
 */
export async function loadIdentity(
  store: DeviceStore,
  makeName: () => string,
): Promise<Identity> {
  let device = await store.load();
  let created = false;
  if (device === null) {
    const made: StoredDevice = {
      secret: generateDeviceSecret(),
      signing: await generateSigningKeyPair(),
      name: makeName(),
      trusted: [],
    };
    device = await store.update((current) => current ?? made);
    created = bytesEqual(device.secret, made.secret);
  }
  let state = await stateOf(device);

  let queue: Promise<unknown> = Promise.resolve();
  /** Runs `task` after the changes before it, whether they worked or not. */
  function inTurn(task: () => Promise<void>): Promise<void> {
    const run = queue.then(task);
    queue = run.catch(() => undefined);
    return run;
  }

  /**
   * Applies `apply` to the stored device, then shows what was stored. If the
   * store was emptied meanwhile, starts from this tab's device again.
   */
  async function commit(
    apply: (current: StoredDevice) => StoredDevice,
  ): Promise<void> {
    const saved = await store.update((current) =>
      apply(current ?? state.device),
    );
    state = await stateOf(saved);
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
    created,
    rename: (name) => inTurn(() => commit((c) => ({ ...c, name }))),
    async renameFrom(sent, from, name) {
      let renamed = false;
      await inTurn(() =>
        commit((c) => {
          // Another device, or a name given meanwhile: kept.
          if (!bytesEqual(c.secret, sent) || c.name !== from) {
            return c;
          }
          renamed = true;
          return { ...c, name };
        }),
      );
      return renamed;
    },
    trust: (d) =>
      inTurn(() =>
        commit((c) => ({
          ...c,
          trusted: [
            ...c.trusted.filter((t) => t.deviceId !== d.deviceId),
            copyTrusted(d),
          ],
        })),
      ),
    untrust: (deviceId) =>
      inTurn(() =>
        commit((c) => ({
          ...c,
          trusted: c.trusted.filter((t) => t.deviceId !== deviceId),
        })),
      ),
    reset: (name) =>
      inTurn(async () => {
        // The new keys are made first: `update`'s function can't be async.
        const secret = generateDeviceSecret();
        const signing = await generateSigningKeyPair();
        await commit((c) => ({
          secret,
          signing,
          name: name ?? c.name,
          trusted: [],
        }));
      }),
    async resetFrom(sent, name) {
      let made = false;
      await inTurn(async () => {
        const secret = generateDeviceSecret();
        const signing = await generateSigningKeyPair();
        await commit((c) => {
          // Another tab's new device: kept, whatever this tab holds.
          if (!bytesEqual(c.secret, sent)) {
            return c;
          }
          made = true;
          return { secret, signing, name: name ?? c.name, trusted: [] };
        });
      });
      return made;
    },
  };
}
