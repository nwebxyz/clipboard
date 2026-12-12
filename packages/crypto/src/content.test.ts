import { expect, test } from 'vitest';
import { utf8 } from './bytes.js';
import { deriveAesKey, generateContentKey } from './content.js';

test('a content key is 32 bytes and a fresh one differs each time', () => {
  expect(generateContentKey()).toHaveLength(32);
  expect(generateContentKey()).not.toEqual(generateContentKey());
});

test.each([0, 16, 31, 33, 64])(
  'deriveAesKey refuses a %i byte content key with a message that has no key in it',
  async (length) => {
    const key = new Uint8Array(length).fill(0xab);
    const failure = await deriveAesKey(key, utf8('info')).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(failure).toBeInstanceOf(RangeError);
    expect((failure as RangeError).message).toBe('Invalid content key length');
  },
);

test('deriveAesKey gives a non-extractable AES-256-GCM key for a 32 byte content key', async () => {
  const key = await deriveAesKey(generateContentKey(), utf8('info'));
  expect(key.extractable).toBe(false);
  expect(key.algorithm).toEqual({ name: 'AES-GCM', length: 256 });
});
