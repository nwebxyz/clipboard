import type { Device } from '@clipboard/proto-gen';
import { type TrustedDevice, trustState } from '@clipboard/protocol';

/*
 * Where another of the account's devices stands with this one
 * (docs/transfer-protocol.md, "My devices"): the trusted list is this
 * device's own word, the account's device list is the API's. A signature is
 * checked only against the trusted list. The device list is used only to
 * notice a changed key, and for the check code of a device not trusted yet,
 * where a key the server swapped shows as two different codes.
 */

const KEY_BYTES = 32;

/** What joining reads about this device and its account. */
export interface Account {
  /** Logged in: own-device joins happen only then. */
  loggedIn(): boolean;
  deviceId(): string;
  /** This device's long-term signing public key. */
  signingPublicKey(): Uint8Array;
  /** Signs a member clipboard key of this device for one clipboard. */
  signMemberKey(
    clipboardId: string,
    publicKey: Uint8Array,
  ): Promise<Uint8Array>;
  /** The account's devices, from the stream's presence: the API's word. */
  myDevices(): readonly Device[];
  /** This device's trusted list: its own word. */
  trusted(): readonly TrustedDevice[];
  /** Adds to the trusted list: only on this device's user's action. */
  trust(d: TrustedDevice): Promise<void>;
}

/**
 * - `trusted`: on the trusted list, and the device list doesn't say
 *   otherwise. `key` is the trusted key: the one to check signatures with.
 * - `new`: not on the trusted list. `key` is the device list's, if listed.
 * - `key-changed`: on the trusted list, but listed with another key. `key` is
 *   the listed one. Warn, and never join or accept by itself.
 */
export type Standing =
  | { state: 'trusted'; key: Uint8Array }
  | { state: 'new' | 'key-changed'; key: Uint8Array | undefined };

/** A device's signing key as the account's device list has it. */
export function listedKey(
  account: Account,
  deviceId: string,
): Uint8Array | undefined {
  const d = account.myDevices().find((x) => x.id === deviceId);
  const key = d?.signingPublicKey;
  return key !== undefined && key.length === KEY_BYTES
    ? new Uint8Array(key)
    : undefined;
}

/** The name the account's device list gives a device, else `fallback`. */
export function listedName(
  account: Account,
  deviceId: string,
  fallback: string,
): string {
  const d = account.myDevices().find((x) => x.id === deviceId);
  return d?.info?.name || fallback;
}

export function standingOf(account: Account, deviceId: string): Standing {
  const trusted = account.trusted();
  const known = trusted.find((t) => t.deviceId === deviceId);
  const listed = listedKey(account, deviceId);
  if (known === undefined) {
    return { state: 'new', key: listed };
  }
  // Compared with the listed key, or, unlisted, with every trusted entry.
  const shown = {
    id: deviceId,
    signingPublicKey: listed ?? known.signingPublicKey,
  };
  if (trustState(shown, trusted) === 'trusted') {
    return { state: 'trusted', key: new Uint8Array(known.signingPublicKey) };
  }
  return { state: 'key-changed', key: listed };
}
