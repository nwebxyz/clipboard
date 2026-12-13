import { type Client, ConnectError } from '@connectrpc/connect';
import { signMemberKey, signOwnerKey } from '@clipboard/crypto';
import {
  type AuthDeviceService,
  type Device,
  Device_KeyAlgorithm,
  DeviceError_Reason,
  DeviceErrorSchema,
  type DeviceInfo,
  type PublicDeviceService,
} from '@clipboard/proto-gen';
import type { Identity } from './identity.js';
import type { Account } from './joining/trust.js';
import type { Login } from './login.js';
import type { Store } from './store.js';
import type { EngineState } from './types.js';

/*
 * This device and the account's devices (docs/devices.md, "Logging in and
 * out" and "Renaming"):
 *
 * - Logging in happens in the login pop-up, so the tab keeps its device, its
 *   clipboards and their keys. It then registers the device (CreateDevice,
 *   idempotent) and takes its stream over with the token: a clipboard started
 *   before stays this device's only (`localOnly`).
 * - Logging out leaves every clipboard, deletes the device on the API, and
 *   makes a new device: new secret, new signing key, an empty trusted list,
 *   on a fresh stream.
 * - A device missing from the account's list leaves the trusted list and
 *   the clipboards this tab owns: one the list showed before (removed, or
 *   logged out), and a trusted one the tab never saw listed (removed while
 *   it was closed).
 *
 * The device secret and signing private key never leave the identity: only
 * the public key and signatures are sent.
 */

const NAME_MAX_CHARS = 64;

export interface DevicesDeps {
  store: Store<EngineState>;
  login: Login;
  identity: Identity;
  devices: Client<typeof AuthDeviceService>;
  presence: Client<typeof PublicDeviceService>;
  deviceInfo(name: string): DeviceInfo;
  /** Reopens the stream at once: taken over, or fresh for a new device. */
  reopen(fresh: boolean): void;
  /** Leaves every clipboard the tab holds (best effort) and drops every card. */
  leaveAll(): Promise<void>;
  /**
   * Takes a device out of the clipboards this tab owns, revoked at once.
   * Called again, it takes out only entries it hasn't yet.
   */
  removeFromClipboards(deviceId: string): void;
}

export interface Devices {
  /** What joining reads about this device and its account. */
  readonly account: Account;
  /** Registers this device when logged in. Never rejects. */
  register(): Promise<void>;
  login(): Promise<void>;
  logout(): Promise<void>;
  renameDevice(deviceId: string, name: string): Promise<void>;
  removeDevice(deviceId: string): Promise<void>;
  /** The account's devices, from a presence event. */
  onMyDevices(devices: readonly Device[]): void;
}

function reasonOf(err: unknown): DeviceError_Reason | undefined {
  return ConnectError.from(err).findDetails(DeviceErrorSchema)[0]?.reason;
}

function nameOf(input: string): string {
  const name = input.trim();
  if (name.length === 0 || [...name].length > NAME_MAX_CHARS) {
    throw new Error(`A name has 1 to ${NAME_MAX_CHARS} characters.`);
  }
  return name;
}

export function createDevices(deps: DevicesDeps): Devices {
  const { store, login, identity, devices } = deps;
  /** Devices the account's list showed in this tab: gone from it, untrusted. */
  const listed = new Set<string>();
  /** Gone devices whose untrust is on its way: pruned once, not again meanwhile. */
  const pruning = new Set<string>();
  /**
   * Devices being taken out, by how many takeOut calls: trusted no more while
   * the trusted list is written, though the identity still lists them.
   */
  const untrusting = new Map<string, number>();
  const loggedIn = () => store.get().user !== null;

  function count(deviceId: string, by: 1 | -1) {
    const n = (untrusting.get(deviceId) ?? 0) + by;
    if (n > 0) untrusting.set(deviceId, n);
    else untrusting.delete(deviceId);
  }

  /**
   * Takes a device out: trusted no more and out of the clipboards this tab
   * owns at once, then untrusted on the store. Its entries are revoked again
   * once that settles, worked or not: the device kept asking meanwhile. Only
   * then is the identity's list the one joining reads again.
   */
  async function takeOut(deviceId: string): Promise<void> {
    count(deviceId, 1);
    deps.removeFromClipboards(deviceId);
    try {
      await identity.untrust(deviceId);
    } finally {
      deps.removeFromClipboards(deviceId);
      count(deviceId, -1);
    }
  }

  /**
   * Gone from the account: taken out. An untrust that fails is tried again on
   * the next list.
   */
  function prune(deviceId: string) {
    listed.delete(deviceId);
    if (pruning.has(deviceId)) return;
    pruning.add(deviceId);
    void takeOut(deviceId)
      .catch(() => undefined)
      .finally(() => pruning.delete(deviceId));
  }

  const account: Account = {
    loggedIn,
    deviceId: () => identity.deviceId,
    signingPublicKey: () => new Uint8Array(identity.signing.publicKey),
    signMemberKey: (clipboardId, publicKey) =>
      signMemberKey(
        identity.signing.privateKey,
        clipboardId,
        identity.deviceId,
        publicKey,
      ),
    myDevices: () => store.get().myDevices,
    trusted: () =>
      untrusting.size === 0
        ? identity.trusted
        : identity.trusted.filter((t) => !untrusting.has(t.deviceId)),
    trust: (d) => identity.trust(d),
  };

  /** Shows this device as the identity has it now. */
  function showSelf() {
    const self = {
      deviceId: identity.deviceId,
      name: identity.name,
      info: deps.deviceInfo(identity.name),
    };
    store.update((s) => ({ ...s, self }));
  }

  const createDevice = () =>
    devices.createDevice({
      info: deps.deviceInfo(identity.name),
      signingPublicKey: identity.signing.publicKey,
      signingAlgorithm: Device_KeyAlgorithm.ED25519,
    });

  /** Shows the new device `identity.reset()` made: nothing listed yet. */
  function showRenewed() {
    listed.clear();
    showSelf();
    store.update((s) => ({ ...s, myDevices: [] }));
  }

  /** A new device: new secret and signing key, nothing trusted. */
  async function renew() {
    await identity.reset();
    showRenewed();
  }

  /**
   * Registers this device. Its ID taken by another account, or with another
   * signing key, it becomes a new device (`renewed`). Past the account's
   * device limit it stays unregistered.
   */
  async function register(): Promise<{ renewed: boolean }> {
    if (!loggedIn()) return { renewed: false };
    try {
      await createDevice();
      return { renewed: false };
    } catch (err) {
      const reason = reasonOf(err);
      if (
        reason !== DeviceError_Reason.REGISTERED_TO_ANOTHER_USER &&
        reason !== DeviceError_Reason.SIGNING_KEY_CHANGED
      ) {
        return { renewed: false };
      }
    }
    await deps.leaveAll();
    await renew();
    await createDevice().catch(() => undefined);
    return { renewed: true };
  }

  return {
    account,

    async register() {
      await register().catch(() => undefined);
    },

    async login() {
      await login.login();
      store.update((s) => ({ ...s, user: login.current() }));
      const { renewed } = await register().catch(() => ({ renewed: false }));
      // The same stream, now with the token; a new device needs a new one.
      deps.reopen(renewed);
    },

    async logout() {
      if (!loggedIn()) return;
      await deps.leaveAll();
      // Its own entry goes from "My devices" while the token still works.
      await devices
        .deleteDevice({ id: identity.deviceId })
        .catch(() => undefined);
      // The new device first: if it can't be made, this tab stays logged in
      // as the old one, never logged out with the old keys and trusted list,
      // and registered again (its entry was deleted above).
      try {
        await identity.reset();
      } catch (err) {
        await register().catch(() => undefined);
        throw err;
      }
      try {
        await login.logout();
      } catch (err) {
        // Still logged in, as the new device: shown and registered as one.
        showRenewed();
        await register().catch(() => undefined);
        deps.reopen(true);
        throw err;
      }
      store.update((s) => ({ ...s, user: null }));
      showRenewed();
      deps.reopen(true);
    },

    async renameDevice(deviceId, input) {
      const name = nameOf(input);
      if (deviceId !== identity.deviceId) {
        if (!loggedIn()) throw new Error('Log in to rename your devices.');
        await devices.updateDevice({ id: deviceId, name });
        return;
      }
      await identity.rename(name);
      showSelf();
      // Saved through the API when registered; else only presence shows it.
      if (loggedIn()) {
        await devices.updateDevice({ id: deviceId, name });
      } else {
        await deps.presence.updatePresence({ info: deps.deviceInfo(name) });
      }
    },

    async removeDevice(deviceId) {
      if (deviceId === identity.deviceId) {
        throw new Error('To remove this device, log out.');
      }
      if (!loggedIn()) throw new Error('Log in to remove your devices.');
      // Taken out before the API is asked, whatever the trusted list's write
      // does: out of the clipboards this tab owns, and not accepted by itself
      // from the first moment. An entry it made during the write is revoked
      // too. Untrusted, it isn't accepted by itself whatever the API answers.
      listed.delete(deviceId);
      await takeOut(deviceId);
      await devices.deleteDevice({ id: deviceId });
      store.update((s) => ({
        ...s,
        myDevices: s.myDevices.filter((d) => d.id !== deviceId),
      }));
    },

    onMyDevices(list) {
      // A list without this device isn't the account's yet (not registered).
      if (!list.some((d) => d.id === identity.deviceId)) return;
      const now = new Set(list.map((d) => d.id));
      // Listed, then gone (removed elsewhere, or logged out), or trusted and
      // not listed (it may have gone while this tab was closed): untrusted,
      // and out of the clipboards this tab owns.
      const gone = new Set(
        [...listed, ...identity.trusted.map((t) => t.deviceId)].filter(
          (id) => !now.has(id),
        ),
      );
      for (const id of gone) prune(id);
      for (const id of now) listed.add(id);
    },
  };
}

/** The owner's signature on a new clipboard key, or undefined when logged out. */
export function ownerKeySigner(
  identity: Identity,
  loggedIn: () => boolean,
): (publicKey: Uint8Array) => Promise<Uint8Array | undefined> {
  return async (publicKey) =>
    loggedIn()
      ? signOwnerKey(identity.signing.privateKey, identity.deviceId, publicKey)
      : undefined;
}
