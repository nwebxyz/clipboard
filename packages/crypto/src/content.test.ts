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

test('the info is copied before the first await', async () => {
  const contentKey = generateContentKey();
  const info = utf8('some info');
  const pending = deriveAesKey(contentKey, info);
  // Right after the call, before anything is awaited.
  info.fill(0);
  const key = await pending;
  const expected = await deriveAesKey(contentKey, utf8('some info'));

  const iv = new Uint8Array(12);
  const plain = new Uint8Array([1, 2, 3]);
  const seal = async (k: CryptoKey) =>
    new Uint8Array(
      await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, plain),
    );
  expect(await seal(key)).toEqual(await seal(expected));
});
