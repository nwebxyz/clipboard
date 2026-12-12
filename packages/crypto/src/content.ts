import { randomBytes } from './bytes.js';

const CONTENT_KEY_BYTES = 32;

/**
 * A fresh content key for one item: 32 random bytes. It never leaves the
 * devices that add or read the item, except wrapped to a reader.
 */
export function generateContentKey(): Uint8Array<ArrayBuffer> {
  return randomBytes(CONTENT_KEY_BYTES);
}

/**
 * Derives a non-extractable AES-256-GCM key from a content key:
 * HKDF-SHA256(contentKey, salt = empty, info). Each use of a content key passes
 * its own `info` label, so the header key and the body key are unrelated.
 */
export async function deriveAesKey(
  contentKey: Uint8Array,
  info: Uint8Array,
): Promise<CryptoKey> {
  // Copies, so the inputs can be any view and can't change during the awaits.
  const material = await crypto.subtle.importKey(
    'raw',
    new Uint8Array(contentKey),
    'HKDF',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(0),
      info: new Uint8Array(info),
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}
