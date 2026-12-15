import { randomBytes } from './bytes.js';

/** Bytes in a content key. */
export const CONTENT_KEY_BYTES = 32;

/**
 * A fresh content key for one item: 32 random bytes. It never leaves the
 * devices that add or read the item, except wrapped to a reader.
 */
export function generateContentKey(): Uint8Array<ArrayBuffer> {
  return randomBytes(CONTENT_KEY_BYTES);
}

/**
 * Throws a `RangeError` unless `contentKey` is 32 bytes. The message is fixed,
 * so it never carries any of the key.
 */
export function assertContentKey(contentKey: Uint8Array): void {
  if (contentKey.length !== CONTENT_KEY_BYTES) {
    throw new RangeError('Invalid content key length');
  }
}

/**
 * HKDF-SHA256(secret, salt = empty, info) as a non-extractable AES-256-GCM key.
 * The one place the protocol runs HKDF: content keys (`deriveAesKey`) and X25519
 * shared secrets (key wrapping) both come through here.
 */
export async function hkdfAesKey(
  secret: Uint8Array,
  info: Uint8Array,
): Promise<CryptoKey> {
  // Copies, taken before the first await so the inputs can be any view and
  // can't change while this waits.
  const infoCopy = new Uint8Array(info);
  const material = await crypto.subtle.importKey(
    'raw',
    new Uint8Array(secret),
    'HKDF',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(0),
      info: infoCopy,
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/**
 * Derives a non-extractable AES-256-GCM key from a content key:
 * HKDF-SHA256(contentKey, salt = empty, info). Each use of a content key passes
 * its own `info` label, so the header key and the body key are unrelated.
 * Throws a `RangeError` if the content key isn't 32 bytes.
 */
export async function deriveAesKey(
  contentKey: Uint8Array,
  info: Uint8Array,
): Promise<CryptoKey> {
  assertContentKey(contentKey);
  return hkdfAesKey(contentKey, info);
}
