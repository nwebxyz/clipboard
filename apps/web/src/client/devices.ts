import { type Client, ConnectError } from '@connectrpc/connect';
import {
  DEVICE_NAME_MAX_LENGTH,
  DEVICE_NAME_MIN_LENGTH,
} from '@clipboard/config';
import { bytesEqual, signMemberKey, signOwnerKey } from '@clipboard/crypto';
import {
  type AuthDeviceService,
  type Device,
  Device_KeyAlgorithm,
  DeviceError_Reason,
  DeviceErrorSchema,
  type DeviceInfo,
  type PresenceEvent,
  type PublicDeviceService,
} from '@clipboard/proto-gen';
import type { Identity } from './identity';
import type { Account } from './joining/trust';
import type { Login, LoginProvider, LoginUser } from './login';
import type { Store } from './store';
import type { EngineState } from './types';

/*
 * This device and the account's devices (docs/devices.md, "Logging in and
 * out" and "Renaming"):
 *
 * - Logging in happens in the login pop-up, so the tab keeps its device, its
 *   clipboards and their keys. It then registers the device (CreateDevice,
 *   idempotent) and takes its stream over with the token: a clipboard started
 *   before stays this device's only (`localOnly`).
 * - Logging out leaves every clipboard, deletes the device on the API, and
 *   makes a new device: new secret, new signing key, an empty trusted list
 *   and a new name, on a fresh stream. A DeleteDevice that fails doesn't
 *   stop it: `notRemoved` says which device stays on the account.
 * - A login or logout that happens outside this tab's own (in another tab,
 *   which shares the login and the device, or the provider ending the login)
 *   is followed the same way. Logged out elsewhere, the tab leaves every
 *   clipboard as this device alone, and takes the new device the other tab
 *   made, or makes one when none did; with no token left it can't delete the
 *   old one, so `notRemoved` names it. Logged in elsewhere, it registers and
 *   takes its stream over with the token. Another account is both.
 * - A call the API answers by refusing the device itself (an invalid
 *   secret, its ID registered to another account, another signing key) makes
 *   a new identity the same way, keeping the name: its clipboards are left
 *   (a clipboard can't survive a device ID change), and it's registered when
 *   logged in. Past the account's device limit it stays unregistered, and
 *   `unregistered` says why.
 * - This device is renamed through UpdateDevice only while it's registered
 *   (in the last "My devices" list); otherwise through UpdatePresence, even
 *   when logged in.
 * - A name this tab just drew (the first run's, or the new device's at a
 *   logout, here or followed from elsewhere, when this tab made it) is
 *   checked once, on the first presence event of a stream that connected
 *   as that device, against "On this network" and "My devices" (but for
 *   this device's own entry). A taken one gives way to `uniqueName`'s, saved
 *   and sent as a rename is, unless a name was given meanwhile. A
 *   registered device's UpdateDevice that fails goes again on the next
 *   reconnect; an unregistered one's next stream carries the name anyway.
 *   A name kept from before, or typed, is never checked.
 * - A device missing from the account's list leaves the trusted list: one
 *   the list showed before (removed, or logged out), and a trusted one the
 *   tab never saw listed (removed while it was closed). Only the trusted
 *   list: a clipboard it's in keeps it as a member.
 *
 * The device secret and signing private key never leave the identity: only
 * the public key and signatures are sent.
 */

export interface DevicesDeps {
  store: Store<EngineState>;
  login: Login;
  identity: Identity;
  devices: Client<typeof AuthDeviceService>;
  presence: Client<typeof PublicDeviceService>;
  deviceInfo(name: string): DeviceInfo;
  /** A random name for a new device. */
  makeName(): string;
  /**
   * The name a new device takes, given the one it drew and the names of
   * the devices it can see: `drawn` when none of them has it.
   */
  uniqueName(drawn: string, taken: readonly string[]): string;
  /**
   * Reopens the stream at once: taken over, or fresh for a new device. With
   * `paced`, a back-off under way runs out first.
   */
  reopen(fresh: boolean, paced?: boolean): void;
  /**
   * Leaves every clipboard the tab holds (best effort) and drops every card.
   * With `now`, it names the last stream rather than wait for one to open;
   * with `withoutLogin`, it goes without the login token.
   */
  leaveAll(o?: { now?: boolean; withoutLogin?: boolean }): Promise<void>;
  /** The user shown changed: cards and own-device joins again. */
  userChanged(): void;
}

export interface Devices {
  /** What joining reads about this device and its account. */
  readonly account: Account;
  /** Registers this device when logged in. Never rejects. */
  register(): Promise<void>;
  login(provider?: LoginProvider): Promise<void>;
  logout(): Promise<void>;
  /**
   * The login says the user changed: followed, unless it's this tab's own
   * login or logout on its way, which follows what changed meanwhile once
   * it's done. Never throws.
   */
  onLoginChange(): void;
  /** The engine stopped: no login change is followed from now on. */
  stop(): void;
  renameDevice(deviceId: string, name: string): Promise<void>;
  removeDevice(deviceId: string): Promise<void>;
  /**
   * A presence event: the account's devices, and the devices a name just
   * drawn is checked against.
   */
  onPresence(presence: PresenceEvent): void;
  /**
   * A stream connected, as the device the identity is now: the login it
   * went with, if any, worked.
   */
  onConnected(): void;
  /**
   * The API refused the device a call was sent as (`sentSecret`): a new
   * identity, unless this device is another one already. Never rejects.
   */
  refused(sentSecret: Uint8Array): Promise<void>;
}

function reasonOf(err: unknown): DeviceError_Reason | undefined {
  return ConnectError.from(err).findDetails(DeviceErrorSchema)[0]?.reason;
}

function nameOf(input: string): string {
  const name = input.trim();
  const length = [...name].length;
  if (length < DEVICE_NAME_MIN_LENGTH || length > DEVICE_NAME_MAX_LENGTH) {
    throw new Error(
      `A name has ${DEVICE_NAME_MIN_LENGTH} to ${DEVICE_NAME_MAX_LENGTH} characters.`,
    );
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
   * Devices being untrusted, by how many untrust calls: trusted no more while
   * the trusted list is written, though the identity still lists them.
   */
  const untrusting = new Map<string, number>();
  const loggedIn = () => store.get().user !== null;
  /**
   * The name this tab just drew for this device, not checked yet: once a
   * stream connects as it, the next presence event checks it.
   */
  let drawn:
    { secret: Uint8Array; name: string; connected: boolean } | undefined =
    identity.created
      ? { secret: identity.secret, name: identity.name, connected: false }
      : undefined;
  /**
   * The registered device whose new name UpdateDevice couldn't save (rate
   * limited, say): sent again on the next reconnect, while the account
   * still lists it (off the account, its stream carries the name).
   */
  let nameDue: string | undefined;

  function count(deviceId: string, by: 1 | -1) {
    const n = (untrusting.get(deviceId) ?? 0) + by;
    if (n > 0) {
      untrusting.set(deviceId, n);
    } else {
      untrusting.delete(deviceId);
    }
  }

  /**
   * Trusted no more at once, then untrusted on the store. Only once that
   * settles, worked or not, is the identity's list the one joining reads
   * again.
   */
  async function untrust(deviceId: string): Promise<void> {
    count(deviceId, 1);
    try {
      await identity.untrust(deviceId);
    } finally {
      count(deviceId, -1);
    }
  }

  /**
   * Gone from the account: untrusted. An untrust that fails is tried again on
   * the next list.
   */
  function prune(deviceId: string) {
    listed.delete(deviceId);
    if (pruning.has(deviceId)) {
      return;
    }
    pruning.add(deviceId);
    void untrust(deviceId)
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

  function showUnregistered(unregistered: EngineState['unregistered']) {
    store.update((s) =>
      s.unregistered === unregistered ? s : { ...s, unregistered },
    );
  }

  /**
   * Shows `user`, with what else changes with it. A refused token is the
   * last login's: no longer said. Cards and joins again when the user did.
   */
  function showUser(
    user: LoginUser | null,
    with_: Partial<
      Pick<EngineState, 'unregistered' | 'notRemoved' | 'followingLogin'>
    > = {},
  ) {
    const before = store.get().user;
    store.update((s) => ({ ...s, ...with_, user, loginRefused: false }));
    if (user !== before) {
      deps.userChanged();
    }
  }

  /**
   * A CreateDevice that failed for any other reason than a refusal of the
   * device or the device limit (rate limited, say): one of the tab's own
   * steps, it goes again by itself on the next reconnect. `skip` lets the
   * stream that opens right after it (start, login, a new identity) go by,
   * so it isn't sent again at once.
   */
  const again = { due: false, skip: false };
  /** Registers again on the next reconnect; `opening`: a stream opens next. */
  function goAgain(opening: boolean) {
    again.due = true;
    again.skip = opening;
  }

  /**
   * CreateDevice for this device. Past the account's device limit it stays
   * unregistered, and says why. Rejects on any other error.
   */
  async function create(): Promise<void> {
    try {
      await createDevice();
      again.due = false;
      showUnregistered(null);
    } catch (err) {
      if (reasonOf(err) !== DeviceError_Reason.DEVICE_LIMIT) {
        throw err;
      }
      showUnregistered('device-limit');
    }
  }

  /** The new identity being made, so several refusals make one. */
  let renewing: Promise<boolean> | undefined;
  /**
   * A new identity was made and no stream has connected as it yet: refusals
   * make no other one meanwhile. A refusal that repeats (a proxy that mangles
   * the secret, say) then only backs off, as the stream does.
   */
  let unconfirmed = false;

  /**
   * A new identity for the device that was sent as `sent`: new secret and
   * signing key, nothing trusted, the same name. Its clipboards are left
   * first, registered when logged in, on a fresh stream that waits out a
   * back-off under way. Nothing to do when this device is another one
   * already (renewed here, or in another tab), or while the last new
   * identity hasn't connected. Resolves whether it made one.
   */
  function renewFor(sent: Uint8Array): Promise<boolean> {
    if (renewing) {
      return renewing;
    }
    if (unconfirmed || !bytesEqual(sent, identity.secret)) {
      return Promise.resolve(false);
    }
    renewing = (async () => {
      // The stream may be the call refused: the last one is named. Without
      // the token: the API refuses it for a device registered to another
      // account.
      await deps.leaveAll({ now: true, withoutLogin: true });
      await identity.reset();
      unconfirmed = true;
      showRenewed();
      showUnregistered(null);
      if (loggedIn()) {
        await create().catch(() => goAgain(true));
      }
      deps.reopen(true, true);
      return true;
    })().finally(() => {
      renewing = undefined;
    });
    return renewing;
  }

  /**
   * Registers this device. Refused as a device (its ID taken by another
   * account, another signing key), it becomes a new device (`renewed`), on a
   * fresh stream. Past the account's device limit it stays unregistered.
   * Failing otherwise, it goes again on the next reconnect; `opening`: a
   * stream opens right after this (start, login), which doesn't count.
   */
  async function register(opening = true): Promise<{ renewed: boolean }> {
    if (!loggedIn()) {
      return { renewed: false };
    }
    const sent = identity.secret;
    try {
      await create();
      return { renewed: false };
    } catch (err) {
      const reason = reasonOf(err);
      if (
        reason !== DeviceError_Reason.REGISTERED_TO_ANOTHER_USER &&
        reason !== DeviceError_Reason.SIGNING_KEY_CHANGED &&
        reason !== DeviceError_Reason.DEVICE_SECRET_INVALID
      ) {
        goAgain(opening);
        return { renewed: false };
      }
    }
    // The transport told `refused` already: this waits for the same renewal.
    return { renewed: await renewFor(sent) };
  }

  async function logout() {
    // A follow on its way (another tab's logout, say) settles first: this tab
    // may be logged out by then, on the device the other tab made.
    await following;
    if (!loggedIn()) {
      return;
    }
    await deps.leaveAll();
    const sent = identity.secret;
    const old = { deviceId: identity.deviceId, name: identity.name };
    // Its own entry goes from "My devices" while the token still works.
    const removed = await devices.deleteDevice({ id: old.deviceId }).then(
      () => true,
      () => false,
    );
    // The new device first: if it can't be made, this tab stays logged in
    // as the old one, never logged out with the old keys and trusted list,
    // and registered again (its entry was deleted above). One another tab's
    // logout made already (its Firebase told this tab late) is taken as it is.
    let made: boolean;
    let name: string;
    try {
      name = deps.makeName();
      made = await identity.resetFrom(sent, name);
    } catch (err) {
      // The same stream goes on: no stream opens after this one.
      await register(false).catch(() => undefined);
      throw err;
    }
    // The name this tab drew is checked on the fresh stream: recorded just
    // before it opens, so no stream of the old device arms the check.
    try {
      await login.logout();
    } catch (err) {
      // Still logged in, as the new device: shown and registered as one.
      showRenewed();
      await register().catch(() => undefined);
      if (made) {
        drew(name);
      }
      deps.reopen(true);
      throw err;
    }
    // A tab that logged out first took the old device off the account.
    const notRemoved = removed || !made ? null : old;
    showUser(null, { unregistered: null, notRemoved });
    showRenewed();
    if (made) {
      drew(name);
    }
    deps.reopen(true);
  }

  /**
   * Sends this device's new name: saved through the API when it's
   * registered (as `deviceId`); else only presence shows it.
   */
  async function sendName(deviceId: string, name: string, registered: boolean) {
    if (registered) {
      await devices.updateDevice({ id: deviceId, name });
    } else {
      await deps.presence.updatePresence({ info: deps.deviceInfo(name) });
    }
  }

  /** A new identity whose name this tab drew: checked once it's online. */
  function drew(name: string) {
    drawn = { secret: identity.secret, name, connected: false };
  }

  /**
   * The name just drawn, against the devices this one can see: a taken one
   * gives way to `uniqueName`'s, saved and sent, unless the stored device
   * is another one or has another name by now. Only once.
   */
  async function checkDrawn(presence: PresenceEvent) {
    const check = drawn;
    if (check === undefined || !check.connected) {
      return;
    }
    drawn = undefined;
    // Renamed meanwhile: the person's name stays.
    if (identity.name !== check.name) {
      return;
    }
    const self = identity.deviceId;
    const others = [
      ...presence.nearby,
      ...presence.myDevices.filter((d) => d.id !== self),
    ];
    const taken = others.flatMap((d) => (d.info ? [d.info.name] : []));
    const name = deps.uniqueName(check.name, taken);
    if (name === check.name) {
      return;
    }
    const renamed = await identity.renameFrom(check.secret, check.name, name);
    // Kept as it was stored: shown, if it's still this device.
    if (!renamed) {
      if (identity.deviceId === self) {
        showSelf();
      }
      return;
    }
    showSelf();
    const registered = presence.myDevices.some((d) => d.id === self);
    // Unregistered, the next stream carries the name anyway.
    await sendName(self, name, registered).catch(() => {
      if (registered) {
        nameDue = self;
      }
    });
  }

  /** The name UpdateDevice couldn't save, sent again; due again if it fails. */
  function saveDue() {
    const deviceId = nameDue;
    nameDue = undefined;
    if (deviceId !== identity.deviceId || !loggedIn()) {
      return;
    }
    if (!store.get().myDevices.some((d) => d.id === deviceId)) {
      return;
    }
    void devices
      .updateDevice({ id: deviceId, name: identity.name })
      .catch(() => {
        nameDue = deviceId;
      });
  }

  async function renameDevice(deviceId: string, input: string) {
    const name = nameOf(input);
    if (deviceId !== identity.deviceId) {
      if (!loggedIn()) {
        throw new Error('Log in to rename your devices.');
      }
      await devices.updateDevice({ id: deviceId, name });
      return;
    }
    // Registered: in the last "My devices" list, read before the rename.
    const registered = store.get().myDevices.some((d) => d.id === deviceId);
    await identity.rename(name);
    showSelf();
    await sendName(deviceId, name, registered);
  }

  async function removeDevice(deviceId: string) {
    if (deviceId === identity.deviceId) {
      throw new Error('To remove this device, log out.');
    }
    if (!loggedIn()) {
      throw new Error('Log in to remove your devices.');
    }
    // Untrusted before the API is asked: not accepted by itself from the
    // first moment, while the trusted list is written too, and whatever the
    // API answers. A clipboard it's in keeps it as a member.
    listed.delete(deviceId);
    await untrust(deviceId);
    await devices.deleteDevice({ id: deviceId });
    store.update((s) => ({
      ...s,
      myDevices: s.myDevices.filter((d) => d.id !== deviceId),
    }));
  }

  function onPresence(presence: PresenceEvent) {
    onMyDevices(presence.myDevices);
    void checkDrawn(presence).catch(() => undefined);
  }

  function onMyDevices(list: readonly Device[]) {
    // A list without this device isn't the account's yet (not registered).
    if (!list.some((d) => d.id === identity.deviceId)) {
      return;
    }
    const now = new Set(list.map((d) => d.id));
    // Listed, then gone (removed elsewhere, or logged out), or trusted and
    // not listed (it may have gone while this tab was closed): untrusted.
    const gone = new Set(
      [...listed, ...identity.trusted.map((t) => t.deviceId)].filter(
        (id) => !now.has(id),
      ),
    );
    for (const id of gone) {
      prune(id);
    }
    for (const id of now) {
      listed.add(id);
    }
  }

  /**
   * Logged in, by this tab or elsewhere: shown, registered, and the stream
   * taken over with the token.
   */
  async function loggedInNow() {
    // "My devices" lists a device a logout couldn't remove. Followed until
    // registered and the stream taken over (`followingLogin`).
    showUser(login.current(), { notRemoved: null, followingLogin: true });
    try {
      const { renewed } = await register().catch(() => ({ renewed: false }));
      // The same stream, now with the token; a new device opened its own.
      if (!renewed) {
        deps.reopen(false);
      }
    } finally {
      store.update((s) => ({ ...s, followingLogin: false }));
    }
  }

  /**
   * Logged out elsewhere: the token's gone, so this tab can't log out as it
   * would itself. It leaves every clipboard as this device alone, then takes
   * the new device the other tab made, or makes one (a login the provider
   * ended), on a fresh stream. One it made leaves the old one on the account,
   * which `notRemoved` says; another tab's logout took it off. If the new
   * device can't be made, it stays this device, logged out.
   */
  async function loggedOutElsewhere() {
    const sent = identity.secret;
    const old = { deviceId: identity.deviceId, name: identity.name };
    await deps.leaveAll({ withoutLogin: true });
    const name = deps.makeName();
    const made = await identity.resetFrom(sent, name).catch(() => false);
    if (made) {
      drew(name);
    }
    showUser(null, { unregistered: null, notRemoved: made ? old : null });
    showRenewed();
    deps.reopen(true);
  }

  /** This tab's own logins and logouts on their way: not followed. */
  let own = 0;
  let following: Promise<void> = Promise.resolve();
  /** The engine stopped: nothing is followed, so no tab's device changes. */
  let stopped = false;

  /** Brings the tab to the user the login has now, one change at a time. */
  function follow() {
    following = following.then(followOnce).catch(() => undefined);
  }

  async function followOnce() {
    if (own > 0 || stopped) {
      return;
    }
    const now = login.current();
    const shown = store.get().user;
    if (now?.id === shown?.id) {
      // The same account, or still none: shown as the login has it.
      if (now !== shown) {
        showUser(now);
      }
      return;
    }
    if (shown !== null) {
      await loggedOutElsewhere();
    }
    if (own === 0 && login.current() !== null) {
      await loggedInNow();
    }
  }

  /** Runs this tab's own login or logout, then follows what changed meanwhile. */
  async function asOwn(action: () => Promise<void>): Promise<void> {
    own++;
    try {
      await action();
    } finally {
      own--;
      follow();
    }
  }

  return {
    account,

    async register() {
      await register().catch(() => undefined);
    },

    // Not async before the login's: its pop-up opens in the caller's turn.
    login: (provider) =>
      asOwn(async () => {
        await login.login(provider);
        await loggedInNow();
      }),

    onLoginChange: follow,

    stop() {
      stopped = true;
    },

    logout: () => asOwn(logout),

    renameDevice,

    removeDevice,

    onPresence,

    async refused(sent) {
      await renewFor(sent).catch(() => undefined);
    },

    onConnected() {
      store.update((s) => (s.loginRefused ? { ...s, loginRefused: false } : s));
      unconfirmed = false;
      if (drawn !== undefined) {
        drawn.connected = true;
      }
      if (nameDue !== undefined) {
        saveDue();
      }
      if (!again.due) {
        return;
      }
      if (again.skip) {
        again.skip = false;
        return;
      }
      again.due = false;
      void register(false).catch(() => undefined);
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
