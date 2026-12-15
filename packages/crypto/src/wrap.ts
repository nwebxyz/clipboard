import { bytesEqual, concatBytes, randomBytes, utf8 } from './bytes.js';
import { CONTENT_KEY_BYTES, assertContentKey, hkdfAesKey } from './content.js';
import { DecryptError } from './errors.js';
import { importX25519PublicKey } from './keys.js';
import { LABELS } from './labels.js';

const VERSION = 1;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const TAG_BITS = TAG_BYTES * 8;
const PUBLIC_KEY_BYTES = 32;
const WRAPPED_BYTES = 1 + NONCE_BYTES + CONTENT_KEY_BYTES + TAG_BYTES;

/**
 * What a wrapped key is bound to: the clipboard and both public keys. A key
 * wrapped for one clipboard, or for one direction between two keys, can't be
 * opened under any other context.
 */
export interface WrapContext {
  clipboardId: string;
  /** Raw X25519 public key of the device that wrapped the key, 32 bytes. */
  uploaderPublicKey: Uint8Array;
  /** Raw X25519 public key of the device the key is wrapped for, 32 bytes. */
  readerPublicKey: Uint8Array;
}

/**
 * The wrap key, an AES-256-GCM key from the X25519 shared secret of `ownPrivate`
 * and `otherPublic`: HKDF-SHA256(secret, salt = empty, info = "clipboard.now
 * wrap v1" ‖ clipboardId ‖ uploaderPublicKey ‖ readerPublicKey). Both parties
 * get the same key, and it's bound to the context. The public keys are 32 bytes
 * each, so `info` has exactly one reading.
 *
 * A public key of small order (u = 0 or u = 1, for instance) gives an all-zero
 * shared secret whatever the private key, and a key wrapped under it could be
 * opened by anyone. WebCrypto may refuse that with its own error, but this
 * doesn't rely on it: an all-zero secret throws `RangeError('Invalid public
 * key')`, which `unwrap` turns into a `DecryptError` like every other failure.
 */
async function deriveWrapKey(
  ownPrivateKey: CryptoKey,
  otherPublicKey: Uint8Array,
  ctx: WrapContext,
): Promise<CryptoKey> {
  if (
    ctx.uploaderPublicKey.length !== PUBLIC_KEY_BYTES ||
    ctx.readerPublicKey.length !== PUBLIC_KEY_BYTES
  ) {
    throw new RangeError('Invalid public key');
  }
  // Copied before the awaits, so the caller can't change them in between.
  const info = concatBytes(
    utf8(LABELS.wrap),
    utf8(ctx.clipboardId),
    ctx.uploaderPublicKey,
    ctx.readerPublicKey,
  );
  const secret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'X25519', public: await importX25519PublicKey(otherPublicKey) },
      ownPrivateKey,
      256,
    ),
  );
  if (bytesEqual(secret, new Uint8Array(secret.length))) {
    throw new RangeError('Invalid public key');
  }
  return hkdfAesKey(secret, info);
}

/**
 * Wraps a content key to one reader:
 * 0x01 ‖ nonce(12) ‖ AES-256-GCM(wrapKey, contentKey), 61 bytes, where wrapKey
 * comes from the X25519 shared secret of `ownPrivateKey` and `otherPublicKey`
 * and is bound to `ctx` (see `deriveWrapKey`). The uploader wraps with its own
 * private key and the reader's public key.
 *
 * `otherPublicKey` must be `ctx.readerPublicKey`: a key wrapped with one public
 * key under a context that names another could never be opened, so it is
 * refused up front.
 *
 * Throws a `RangeError` for a content key that isn't 32 bytes, a public key
 * that isn't 32 bytes, a context whose reader isn't `otherPublicKey` (`Invalid
 * wrap context`), or a public key that gives an all-zero shared secret. A
 * low-order public key (u = 0 or u = 1) fails with an error that isn't a
 * `DecryptError`: the platform's own when WebCrypto refuses the key, otherwise
 * `RangeError('Invalid public key')`.
 */
export async function wrapContentKey(
  contentKey: Uint8Array,
  ownPrivateKey: CryptoKey,
  otherPublicKey: Uint8Array,
  ctx: WrapContext,
): Promise<Uint8Array<ArrayBuffer>> {
  return wrapContentKeyWithNonce(
    contentKey,
    ownPrivateKey,
    otherPublicKey,
    ctx,
    randomBytes(NONCE_BYTES),
  );
}

/**
 * `wrapContentKey` with the nonce given, for test vectors only. The wrap key is
 * the same for every item between two keys in one clipboard, so reusing a nonce
 * breaks AES-GCM, and nothing else may call this.
 */
export async function wrapContentKeyWithNonce(
  contentKey: Uint8Array,
  ownPrivateKey: CryptoKey,
  otherPublicKey: Uint8Array,
  ctx: WrapContext,
  nonce: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  assertContentKey(contentKey);
  if (nonce.length !== NONCE_BYTES) {
    throw new RangeError('Invalid nonce length');
  }
  if (!bytesEqual(otherPublicKey, ctx.readerPublicKey)) {
    throw new RangeError('Invalid wrap context');
  }
  // Copies, so the inputs can't change during the awaits.
  const key = new Uint8Array(contentKey);
  const iv = new Uint8Array(nonce);
  const wrapKey = await deriveWrapKey(ownPrivateKey, otherPublicKey, ctx);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, tagLength: TAG_BITS },
    wrapKey,
    key,
  );
  return concatBytes(new Uint8Array([VERSION]), iv, new Uint8Array(ciphertext));
}

/**
 * Opens a wrapped content key: the reader unwraps with its own private key and
 * the uploader's public key, under the same `ctx` the uploader used. Every
 * failure (wrong length or version, another reader, clipboard or direction, an
 * `otherPublicKey` that isn't `ctx.uploaderPublicKey`, tampering, a bad public
 * key) throws the same `DecryptError`.
 */
export async function unwrapContentKey(
  wrapped: Uint8Array,
  ownPrivateKey: CryptoKey,
  otherPublicKey: Uint8Array,
  ctx: WrapContext,
): Promise<Uint8Array<ArrayBuffer>> {
  try {
    // A copy, so the input can be any view and can't change during the awaits.
    const bytes = new Uint8Array(wrapped);
    if (bytes.length !== WRAPPED_BYTES || bytes[0] !== VERSION) {
      throw new DecryptError();
    }
    if (!bytesEqual(otherPublicKey, ctx.uploaderPublicKey)) {
      throw new DecryptError();
    }
    const wrapKey = await deriveWrapKey(ownPrivateKey, otherPublicKey, ctx);
    const contentKey = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: bytes.slice(1, 1 + NONCE_BYTES),
        tagLength: TAG_BITS,
      },
      wrapKey,
      bytes.slice(1 + NONCE_BYTES),
    );
    return new Uint8Array(contentKey);
  } catch {
    throw new DecryptError();
  }
}
