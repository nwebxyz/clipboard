import { fromBinary, toBinary } from '@bufbuild/protobuf';
import {
  Item_Kind,
  type ItemHeader,
  ItemHeaderSchema,
} from '@clipboard/proto-gen';
import { concatBytes, randomBytes, utf8 } from './bytes.js';
import { deriveAesKey } from './content.js';
import { DecryptError } from './errors.js';
import { LABELS } from './labels.js';

const VERSION = 1;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const MIN_SEALED_BYTES = 1 + NONCE_BYTES + TAG_BYTES;

/** The item kind as one byte, authenticated with the header. */
function kindBytes(kind: Item_Kind): Uint8Array<ArrayBuffer> {
  if (!Number.isInteger(kind) || kind < 0 || kind > 255) {
    throw new RangeError('Invalid item kind');
  }
  return new Uint8Array([kind]);
}

/**
 * Throws a `RangeError` unless `kind` is one an item can have. `UNKNOWN` (0) is
 * what an unset field reads as, so nothing is ever sealed under it, and neither
 * is a number that isn't in the enum. Opening a header is not checked this way.
 */
function assertSealableKind(kind: Item_Kind): void {
  if (kind === Item_Kind.UNKNOWN || typeof Item_Kind[kind] !== 'string') {
    throw new RangeError('Invalid item kind');
  }
}

/**
 * Seals an item's header under its content key:
 * 0x01 ‖ nonce(12) ‖ AES-256-GCM(headerKey, ItemHeader, additionalData = [kind]),
 * where headerKey = HKDF-SHA256(contentKey, salt = empty, info = "clipboard.now
 * header v1"). The kind is authenticated, so a header can't be moved onto an
 * item of another kind. Throws a `RangeError` for kind `UNKNOWN` or a value
 * that isn't an item kind.
 */
export async function encryptHeader(
  contentKey: Uint8Array,
  kind: Item_Kind,
  header: ItemHeader,
): Promise<Uint8Array<ArrayBuffer>> {
  return encryptHeaderWithNonce(
    contentKey,
    kind,
    header,
    randomBytes(NONCE_BYTES),
  );
}

/**
 * `encryptHeader` with the nonce given, for test vectors only. Reusing a nonce
 * under one key breaks AES-GCM, so nothing else may call this.
 */
export async function encryptHeaderWithNonce(
  contentKey: Uint8Array,
  kind: Item_Kind,
  header: ItemHeader,
  nonce: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  if (nonce.length !== NONCE_BYTES) {
    throw new RangeError('Invalid nonce length');
  }
  assertSealableKind(kind);
  // Everything the caller can change is copied or encoded before the first
  // await, so nothing they do after the call reaches the sealed bytes.
  const iv = new Uint8Array(nonce);
  const additionalData = kindBytes(kind);
  const plaintext = toBinary(ItemHeaderSchema, header);
  const key = await deriveAesKey(contentKey, utf8(LABELS.header));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData },
    key,
    plaintext,
  );
  return concatBytes(new Uint8Array([VERSION]), iv, new Uint8Array(ciphertext));
}

/**
 * Opens a sealed header. Every failure (too short, wrong version, wrong key or
 * kind, tampering, a message that doesn't parse) throws the same `DecryptError`.
 */
export async function decryptHeader(
  contentKey: Uint8Array,
  kind: Item_Kind,
  sealed: Uint8Array,
): Promise<ItemHeader> {
  try {
    // Copies, so the input can be any view and can't change during the awaits.
    const bytes = sealed.slice();
    if (bytes.length < MIN_SEALED_BYTES || bytes[0] !== VERSION) {
      throw new DecryptError();
    }
    const key = await deriveAesKey(contentKey, utf8(LABELS.header));
    const plaintext = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: bytes.slice(1, 1 + NONCE_BYTES),
        additionalData: kindBytes(kind),
      },
      key,
      bytes.slice(1 + NONCE_BYTES),
    );
    return fromBinary(ItemHeaderSchema, new Uint8Array(plaintext));
  } catch {
    throw new DecryptError();
  }
}
