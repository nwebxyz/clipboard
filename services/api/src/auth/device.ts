import { deviceIdFromSecret, fromBase64Url } from '@clipboard/crypto';

/** The header every call carries the device secret in (docs/devices.md). */
export const DEVICE_SECRET_HEADER = 'x-device-secret';

const DEVICE_SECRET_BYTES = 32;

/**
 * The device ID for an `x-device-secret` value, or undefined when it's
 * missing or isn't 32 bytes of unpadded base64url. No I/O.
 */
export async function deviceIdFromHeader(
  value: string | null,
): Promise<string | undefined> {
  if (value === null) {
    return undefined;
  }
  let secret: Uint8Array;
  try {
    secret = fromBase64Url(value);
  } catch {
    return undefined;
  }
  if (secret.length !== DEVICE_SECRET_BYTES) {
    return undefined;
  }
  return deviceIdFromSecret(secret);
}
