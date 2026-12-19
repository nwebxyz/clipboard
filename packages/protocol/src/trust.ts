import { bytesEqual } from '@clipboard/crypto';

/**
 * A device whose long-term signing key this device has checked, from the trusted list kept next to
 * its own device key. Only public keys go in it. See "My devices: trusted devices join
 * automatically" in docs/transfer-protocol.md.
 */
export interface TrustedDevice {
  deviceId: string;
  signingPublicKey: Uint8Array;
  name: string;
}

/**
 * - `trusted`: on the list, with the same key. It may join automatically.
 * - `new`: not on the list. It gets a _Trust & accept_ request.
 * - `key-changed`: on the list, but with another key. Warn, and don't join automatically: the API never
 *   changes a registered device's key, so the server isn't honest.
 */
export type TrustState = 'trusted' | 'new' | 'key-changed';

/**
 * Where `device` stands with this device's trusted list. The key is compared by value, in constant time.
 * A device that appears on the list more than once is `trusted` only if every entry has its key.
 */
export function trustState(
  device: { id: string; signingPublicKey: Uint8Array },
  trusted: readonly TrustedDevice[],
): TrustState {
  const known = trusted.filter((t) => t.deviceId === device.id);
  if (known.length === 0) {
    return 'new';
  }
  return known.every((t) =>
    bytesEqual(t.signingPublicKey, device.signingPublicKey),
  )
    ? 'trusted'
    : 'key-changed';
}
