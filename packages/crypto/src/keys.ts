import { toBase64Url } from './bytes';

const X25519 = { name: 'X25519' } as const;
const KEY_BYTES = 32;

/**
 * A member's key pair for one clipboard. It lives in tab memory only, so the
 * private key can't be exported.
 */
export interface ClipboardKeyPair {
  privateKey: CryptoKey;
  /** Raw X25519 public key, 32 bytes. */
  publicKey: Uint8Array;
}

/** A new X25519 key pair whose private key is non-extractable. */
export async function generateClipboardKeyPair(): Promise<ClipboardKeyPair> {
  const pair = await crypto.subtle.generateKey(X25519, false, ['deriveBits']);
  const publicKey = new Uint8Array(
    await crypto.subtle.exportKey('raw', pair.publicKey),
  );
  return { privateKey: pair.privateKey, publicKey };
}

/** Imports a raw X25519 public key (32 bytes) to derive a shared secret with. */
export async function importX25519PublicKey(
  raw: Uint8Array,
): Promise<CryptoKey> {
  if (raw.length !== KEY_BYTES) {
    throw new RangeError('Invalid public key');
  }
  // A copy, so the input can be any view and can't change during the await.
  return crypto.subtle.importKey('raw', new Uint8Array(raw), X25519, false, []);
}

/**
 * Imports a key pair from its raw bytes, through JWK because WebCrypto has no
 * raw import for an X25519 private key. The private key is non-extractable.
 * For test vectors only: real key pairs come from `generateClipboardKeyPair`
 * and are never created from bytes. The caller must give a matching pair.
 */
export async function importClipboardKeyPair(
  privateRaw: Uint8Array,
  publicRaw: Uint8Array,
): Promise<ClipboardKeyPair> {
  if (privateRaw.length !== KEY_BYTES || publicRaw.length !== KEY_BYTES) {
    throw new RangeError('Invalid key length');
  }
  const publicKey = new Uint8Array(publicRaw);
  const privateKey = await crypto.subtle.importKey(
    'jwk',
    {
      kty: 'OKP',
      crv: 'X25519',
      d: toBase64Url(privateRaw),
      x: toBase64Url(publicKey),
    },
    X25519,
    false,
    ['deriveBits'],
  );
  return { privateKey, publicKey };
}
