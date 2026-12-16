import {
  deviceIdFromSecret,
  generateDeviceSecret,
  toBase64Url,
} from '@clipboard/crypto';
import { DEVICE_SECRET_HEADER } from '../auth/device';
import { TEST_IP_HEADER } from './harness';

/*
 * Callers for tests through a test API: a device (its secret and ID) and the
 * headers a call from it sends.
 */

export interface TestDevice {
  readonly id: string;
  readonly secret: string;
}

export async function newDevice(): Promise<TestDevice> {
  const secret = generateDeviceSecret();
  return { id: await deviceIdFromSecret(secret), secret: toBase64Url(secret) };
}

/** Headers for a call from `device`, signed in as `user` when given. */
export function callHeaders(
  device: TestDevice,
  options: { user?: string; ip?: string } = {},
): Record<string, string> {
  return {
    [DEVICE_SECRET_HEADER]: device.secret,
    [TEST_IP_HEADER]: options.ip ?? '203.0.113.7',
    ...(options.user === undefined
      ? {}
      : { authorization: `Bearer user:${options.user}` }),
  };
}
