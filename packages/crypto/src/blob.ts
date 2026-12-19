import { concatBytes, utf8 } from './bytes';
import { deriveAesKey } from './content';
import { DecryptError } from './errors';
import { LABELS } from './labels';

/** Plaintext bytes per chunk (64 KiB). Only the last chunk may be shorter. */
export const CHUNK_SIZE = 65536;

const VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const TAG_BITS = TAG_BYTES * 8;
const SEALED_CHUNK_SIZE = CHUNK_SIZE + TAG_BYTES;

/** Receives each piece of output as soon as it is ready. */
type Emit = (piece: Uint8Array<ArrayBuffer>) => void;

/**
 * Bytes `encryptBytes` and `createEncryptStream` produce for `plainSize` bytes
 * of input: the version byte, then every chunk with its 16-byte tag. Empty
 * input still has one (empty) chunk, and an exact multiple of the chunk size has
 * no extra empty one.
 */
export function encryptedSize(plainSize: number): number {
  if (!Number.isSafeInteger(plainSize) || plainSize < 0) {
    throw new RangeError('Invalid size');
  }
  return (
    1 + plainSize + TAG_BYTES * Math.max(1, Math.ceil(plainSize / CHUNK_SIZE))
  );
}

/**
 * The IV of chunk `index`: its number as 11 bytes, big endian, then one byte
 * that is 1 on the final chunk and 0 on every other. Every IV under a body key
 * is different, and a chunk can't move, repeat, or be taken for the last.
 */
function chunkIv(index: number, last: boolean): Uint8Array<ArrayBuffer> {
  const iv = new Uint8Array(IV_BYTES);
  // Bytes 0..2 stay zero: the counter is 11 bytes, and 8 of them are plenty.
  new DataView(iv.buffer).setBigUint64(IV_BYTES - 1 - 8, BigInt(index));
  iv[IV_BYTES - 1] = last ? 1 : 0;
  return iv;
}

/**
 * The body key, derived on first use and then reused for every chunk of the
 * stream. The content key is copied, so the caller's can change afterwards.
 */
function bodyKeyOnce(contentKey: Uint8Array): () => Promise<CryptoKey> {
  const secret = new Uint8Array(contentKey);
  let key: Promise<CryptoKey> | undefined;
  return () => (key ??= deriveAesKey(secret, utf8(LABELS.body)));
}

/**
 * The encryption state machine behind the stream and `encryptBytes`, so both
 * frame chunks in exactly one place. It holds back up to one full chunk, because
 * only the next input (or the end of input) says whether that chunk is the last.
 *
 * `push` reads `piece` after awaiting, so the caller must give it a piece that
 * nothing else changes. Calls must not overlap.
 */
function createSealer(contentKey: Uint8Array) {
  const bodyKey = bodyKeyOnce(contentKey);
  const held = new Uint8Array(CHUNK_SIZE);
  let filled = 0;
  let index = 0;

  async function seal(
    plaintext: Uint8Array<ArrayBuffer>,
    last: boolean,
    emit: Emit,
  ): Promise<void> {
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: chunkIv(index, last), tagLength: TAG_BITS },
      await bodyKey(),
      plaintext,
    );
    // The version byte rides on the front of the first chunk.
    emit(
      index === 0
        ? concatBytes(new Uint8Array([VERSION]), new Uint8Array(ciphertext))
        : new Uint8Array(ciphertext),
    );
    index++;
  }

  return {
    async push(piece: Uint8Array<ArrayBuffer>, emit: Emit): Promise<void> {
      let offset = 0;
      while (offset < piece.length) {
        // More input has arrived, so the full chunk held back isn't the last.
        if (filled === CHUNK_SIZE) {
          await seal(held, false, emit);
          filled = 0;
        }
        const n = Math.min(piece.length - offset, CHUNK_SIZE - filled);
        held.set(piece.subarray(offset, offset + n), filled);
        filled += n;
        offset += n;
      }
    },
    /** Seals what is held (possibly nothing) as the final chunk. */
    async finish(emit: Emit): Promise<void> {
      await seal(held.subarray(0, filled), true, emit);
      filled = 0;
    },
  };
}

/**
 * The decryption state machine, the mirror of `createSealer`. A sealed chunk is
 * opened as non-final only while more input is buffered behind it, and whatever
 * is left at the end is opened as the final chunk. Every failure, whatever its
 * cause, is the same `DecryptError`, and nothing from a chunk that failed to
 * open is ever emitted.
 *
 * `push` reads `piece` after awaiting, so the caller must give it a piece that
 * nothing else changes. Calls must not overlap.
 */
function createOpener(contentKey: Uint8Array) {
  const bodyKey = bodyKeyOnce(contentKey);
  const held = new Uint8Array(SEALED_CHUNK_SIZE);
  let filled = 0;
  let index = 0;
  let sawVersion = false;

  async function open(
    sealed: Uint8Array<ArrayBuffer>,
    last: boolean,
    emit: Emit,
  ): Promise<void> {
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: chunkIv(index, last), tagLength: TAG_BITS },
      await bodyKey(),
      sealed,
    );
    index++;
    if (plaintext.byteLength > 0) {
      emit(new Uint8Array(plaintext));
    }
  }

  return {
    async push(piece: Uint8Array<ArrayBuffer>, emit: Emit): Promise<void> {
      try {
        let offset = 0;
        if (!sawVersion && piece.length > 0) {
          if (piece[0] !== VERSION) {
            throw new DecryptError();
          }
          sawVersion = true;
          offset = 1;
        }
        while (offset < piece.length) {
          // More input has arrived, so the full chunk held back isn't the last.
          if (filled === SEALED_CHUNK_SIZE) {
            await open(held, false, emit);
            filled = 0;
          }
          const n = Math.min(piece.length - offset, SEALED_CHUNK_SIZE - filled);
          held.set(piece.subarray(offset, offset + n), filled);
          filled += n;
          offset += n;
        }
      } catch {
        throw new DecryptError();
      }
    },
    /** Opens what is held as the final chunk. */
    async finish(emit: Emit): Promise<void> {
      try {
        // No version byte, or a final chunk too short to hold a tag.
        if (!sawVersion || filled < TAG_BYTES) {
          throw new DecryptError();
        }
        await open(held.subarray(0, filled), true, emit);
        filled = 0;
      } catch {
        throw new DecryptError();
      }
    },
  };
}

/**
 * A transform that seals a body in 64 KiB chunks (STREAM construction):
 * 0x01 ‖ chunk₀ ‖ chunk₁ ‖ …, where chunk i is
 * AES-256-GCM(bodyKey, plaintext[i·64Ki … +64Ki], iv = i as 11 bytes, big
 * endian ‖ last, no additional data), `last` is 1 only on the final chunk, and
 * bodyKey = HKDF-SHA256(contentKey, salt = empty, info = "clipboard.now body
 * v1"). The output doesn't depend on how the input is cut into pieces.
 *
 * WARNING: a content key encrypts exactly one header and exactly one body. The
 * chunk IVs are positions (chunk number ‖ last), not random, so a second body
 * under the same key repeats them, and AES-GCM then gives up the XOR of the two
 * plaintexts and lets an attacker forge chunks. Never reuse a content key, not
 * even for a retry: a retry resends the same ciphertext bytes (or makes the same
 * bytes again from the same plaintext), and anything new gets a fresh key
 * (`generateContentKey`).
 */
export function createEncryptStream(
  contentKey: Uint8Array,
): TransformStream<Uint8Array, Uint8Array> {
  const sealer = createSealer(contentKey);
  return new TransformStream<Uint8Array, Uint8Array>({
    async transform(piece, controller) {
      // A copy, so the writer can't change the bytes while we await.
      await sealer.push(new Uint8Array(piece), (out) => {
        controller.enqueue(out);
      });
    },
    async flush(controller) {
      await sealer.finish((out) => {
        controller.enqueue(out);
      });
    },
  });
}

/**
 * The inverse of `createEncryptStream`. A body that fails (wrong key,
 * tampering, reordering, truncation, a wrong or missing version byte) errors
 * the stream with `DecryptError`, and the plaintext of the chunk that failed is
 * never released.
 *
 * Each chunk is checked as it arrives, so a consumer can receive authentic
 * early chunks and only then see the stream fail (a cut at a chunk boundary is
 * only noticed when the input ends).
 *
 * If the stream fails with `DecryptError`, discard everything it gave you:
 * don't show, save or use any of it.
 *
 * If the source drops instead (a network error, not a decryption failure), the
 * chunks already given were authentic. But this always starts at chunk 0 and
 * expects the version byte, so it can't resume at chunk i yet. The rule for
 * resuming is in docs/transfer-protocol.md ("The encrypted body").
 */
export function createDecryptStream(
  contentKey: Uint8Array,
): TransformStream<Uint8Array, Uint8Array> {
  const opener = createOpener(contentKey);
  return new TransformStream<Uint8Array, Uint8Array>({
    async transform(piece, controller) {
      // A copy, so the writer can't change the bytes while we await.
      await opener.push(new Uint8Array(piece), (out) => {
        controller.enqueue(out);
      });
    },
    async flush(controller) {
      await opener.finish((out) => {
        controller.enqueue(out);
      });
    },
  });
}

/**
 * Seals a whole body in memory. Same bytes as `createEncryptStream` makes.
 *
 * WARNING: a content key encrypts exactly one header and exactly one body.
 * The chunk IVs are positions, not random, so a second body under the same key
 * repeats them and breaks AES-GCM (see `createEncryptStream`). Never reuse a
 * content key: a retry resends the same ciphertext bytes, and anything new gets
 * a fresh key.
 */
export async function encryptBytes(
  contentKey: Uint8Array,
  plain: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  const sealer = createSealer(contentKey);
  const out = new Uint8Array(encryptedSize(plain.length));
  let offset = 0;
  const emit: Emit = (piece) => {
    out.set(piece, offset);
    offset += piece.length;
  };
  await sealer.push(new Uint8Array(plain), emit);
  await sealer.finish(emit);
  return out;
}

/**
 * Opens a whole body in memory. Every failure throws the same `DecryptError`,
 * and nothing is returned unless every chunk and the end of the body check out.
 */
export async function decryptBytes(
  contentKey: Uint8Array,
  sealed: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  // Copies, so the input can be any view and can't change during the awaits.
  const bytes = new Uint8Array(sealed);
  // The version byte and a tag are the least a body can be.
  if (bytes.length < 1 + TAG_BYTES) {
    throw new DecryptError();
  }
  const chunks = Math.ceil((bytes.length - 1) / SEALED_CHUNK_SIZE);
  const out = new Uint8Array(bytes.length - 1 - TAG_BYTES * chunks);
  let offset = 0;
  const opener = createOpener(contentKey);
  try {
    await opener.push(bytes, (piece) => {
      out.set(piece, offset);
      offset += piece.length;
    });
    await opener.finish((piece) => {
      out.set(piece, offset);
      offset += piece.length;
    });
  } catch {
    throw new DecryptError();
  }
  return out;
}
