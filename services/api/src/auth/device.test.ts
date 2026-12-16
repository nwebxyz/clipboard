import { toBase64Url } from '@clipboard/crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { deviceIdFromHeader } from './device';

/*
 * The device ID is a hash of the x-device-secret header (docs/devices.md),
 * worked out with no I/O. Anything but 32 bytes of unpadded base64url is
 * refused.
 */

interface Vector {
  name: string;
  secretHex: string;
  id: string;
}
const vectors = (
  JSON.parse(
    readFileSync(
      new URL('../../../../packages/crypto/vectors/v1.json', import.meta.url),
      'utf8',
    ),
  ) as { deviceId: Vector[] }
).deviceId;

const header = (bytes: Uint8Array) => toBase64Url(bytes);

describe('deviceIdFromHeader', () => {
  test.each(vectors.map((v) => [v.name, v] as const))('%s', async (_, v) => {
    const secret = Uint8Array.from(Buffer.from(v.secretHex, 'hex'));
    expect(await deviceIdFromHeader(header(secret))).toBe(v.id);
  });

  test('refuses anything but 32 bytes of unpadded base64url', async () => {
    const good = header(new Uint8Array(32).fill(7));
    const refused = [
      null,
      '',
      `${good}=`,
      header(new Uint8Array(31)),
      header(new Uint8Array(33)),
      good.replace(/-/g, '+').replace(/_/g, '/').replace(/^./, '+'),
      ` ${good}`,
    ];
    for (const value of refused) {
      expect(await deviceIdFromHeader(value), String(value)).toBeUndefined();
    }
  });
});
