import {
  createEncryptStream,
  encryptBytes,
  encryptHeader,
  generateContentKey,
  type WrapContext,
  wrapContentKey,
} from '@clipboard/crypto';
import type { Item_Kind, ItemHeader } from '@clipboard/proto-gen';

/*
 * The content key of one item this tab adds, made fresh for it and used once:
 * it seals exactly one header and exactly one body (docs/transfer-protocol.md,
 * "Wire format"). The body's chunk IVs are positions, so a second body under
 * the same key would repeat them and break AES-GCM; a second call throws
 * instead. A part that fails is sent again from the bytes already sealed
 * (upload.ts), never sealed again.
 *
 * One case reads a file's body again: a part storage confirmed and then
 * turned out not to have (REASON_UPLOAD_INCOMPLETE), whose bytes the tab no
 * longer holds. `resealStream` seals the same file again under the same key
 * and positions, which gives the very same bytes when the file hasn't
 * changed. A part from it goes only if it matches the fingerprint of its
 * first send (fingerprints.ts), so different content under this key never
 * leaves the tab.
 *
 * Wrapping the key to a reader doesn't encrypt anything under it, so that may
 * happen once per reader: in CreateItem, and in AddItemKeys for members who
 * join later. The key never leaves this object any other way.
 */

export interface ItemSeal {
  readonly kind: Item_Kind;
  /** Seals the header. Once. */
  sealHeader(header: ItemHeader): Promise<Uint8Array<ArrayBuffer>>;
  /** Seals the body as a stream. Once, and not with `sealBytes` too. */
  sealStream(source: ReadableStream<Uint8Array>): ReadableStream<Uint8Array>;
  /** Seals a body held in memory. Once, and not with `sealStream` too. */
  sealBytes(plain: Uint8Array): Promise<Uint8Array<ArrayBuffer>>;
  /**
   * Seals a streamed body again from the same source, to send again parts
   * storage lost; each goes only if it matches its first send. Once, and only
   * after `sealStream`.
   */
  resealStream(source: ReadableStream<Uint8Array>): ReadableStream<Uint8Array>;
  /** The key wrapped for `ctx.readerPublicKey`, with this tab's private key. */
  wrapFor(
    ownPrivateKey: CryptoKey,
    ctx: WrapContext,
  ): Promise<Uint8Array<ArrayBuffer>>;
  /** Overwrites the key: nothing can use it after this. */
  wipe(): void;
}

const ONCE = 'A content key seals one header and one body.';

export function createItemSeal(kind: Item_Kind): ItemSeal {
  const contentKey = generateContentKey();
  let headerSealed = false;
  let bodySealed = false;
  let streamed = false;
  let resealed = false;
  let wiped = false;

  function keyNow(): Uint8Array<ArrayBuffer> {
    if (wiped) {
      throw new Error('This content key is gone.');
    }
    return contentKey;
  }

  function claimBody() {
    if (bodySealed) {
      throw new Error(ONCE);
    }
    bodySealed = true;
  }

  return {
    kind,

    // Async, so every refusal is a rejection; the checks still run at once.
    async sealHeader(header) {
      if (headerSealed) {
        throw new Error(ONCE);
      }
      headerSealed = true;
      return encryptHeader(keyNow(), kind, header);
    },

    sealStream(source) {
      claimBody();
      streamed = true;
      return source.pipeThrough(createEncryptStream(keyNow()));
    },

    resealStream(source) {
      if (!streamed || resealed) {
        throw new Error(ONCE);
      }
      resealed = true;
      return source.pipeThrough(createEncryptStream(keyNow()));
    },

    async sealBytes(plain) {
      claimBody();
      return encryptBytes(keyNow(), plain);
    },

    async wrapFor(ownPrivateKey, ctx) {
      return wrapContentKey(keyNow(), ownPrivateKey, ctx.readerPublicKey, ctx);
    },

    wipe() {
      wiped = true;
      contentKey.fill(0);
    },
  };
}
