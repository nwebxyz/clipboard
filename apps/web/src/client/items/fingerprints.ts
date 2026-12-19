/*
 * The SHA-256 fingerprint of each part's ciphertext as it was first sent
 * (docs/items.md, "Adding an item"). A part storage confirmed and then
 * turned out not to have (REASON_UPLOAD_INCOMPLETE) is sealed again from the
 * file, and goes again only if it's the very ciphertext first sent: the same
 * content key and chunk positions must never send different content. Tab
 * memory only, 32 bytes a part, so at most ITEM_MAX_PARTS × 32 bytes, gone
 * with the upload.
 */

/** A SHA-256 digest's length. */
const FINGERPRINT_BYTES = 32;

/** The file's bytes changed since the part was first sent. */
export class ContentChanged extends Error {
  constructor() {
    super('This file changed while it was sending.');
    this.name = 'ContentChanged';
  }
}

export interface Fingerprints {
  /** Keeps the fingerprint of `part` as first sent. */
  keep(part: number, body: Uint8Array<ArrayBuffer>): Promise<void>;
  /** Rejects with ContentChanged unless `body` is `part` as first sent. */
  check(part: number, body: Uint8Array<ArrayBuffer>): Promise<void>;
}

async function sha256(body: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', body));
}

/** Fingerprints for parts 1 to `partCount`. */
export function createFingerprints(partCount: number): Fingerprints {
  const prints = new Uint8Array(partCount * FINGERPRINT_BYTES);
  const kept = new Set<number>();
  const at = (part: number) => (part - 1) * FINGERPRINT_BYTES;

  return {
    async keep(part, body) {
      if (part < 1 || part > partCount) {
        throw new RangeError('No such part.');
      }
      prints.set(await sha256(body), at(part));
      kept.add(part);
    },

    async check(part, body) {
      if (!kept.has(part)) {
        throw new ContentChanged();
      }
      const print = await sha256(body);
      const first = prints.subarray(at(part), at(part) + FINGERPRINT_BYTES);
      if (!print.every((b, i) => b === first[i])) {
        throw new ContentChanged();
      }
    },
  };
}
