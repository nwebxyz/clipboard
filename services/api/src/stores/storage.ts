import { randomBytes, toBase32Lower } from '@clipboard/crypto';
import type { Clock } from './presence';

/*
 * Object storage for items' encrypted blobs (docs/items.md, "Storage"). The
 * API never carries the bytes: it signs a URL for each upload part and for
 * each download, and the tab talks to storage itself. A signed URL is a
 * credential: it's never logged and never put in an error.
 *
 * Every blob lives at `clipboards/<clipboard id>/<item id>`, and a driver
 * touches nothing outside `clipboards/`, so a bucket can hold other things.
 */

export const BLOB_ROOT = 'clipboards/';

/** Everything one clipboard stores. */
export const blobPrefix = (clipboardId: string): string =>
  `${BLOB_ROOT}${clipboardId}/`;

export const blobKey = (clipboardId: string, itemId: string): string =>
  `${blobPrefix(clipboardId)}${itemId}`;

/** Throws unless it's one clipboard's: a shorter prefix would take more than was meant. */
export function checkBlobPrefix(prefix: string): void {
  if (!/^clipboards\/[a-z2-7]{26}\/$/.test(prefix)) {
    throw new Error("Not a clipboard's blob prefix");
  }
}

/** A multipart upload: every part is `partSize` bytes except the last. */
export interface Upload {
  readonly key: string;
  readonly uploadId: string;
  readonly size: number;
  readonly partSize: number;
}

/** A part storage holds. `tag` is storage's own name for its content. */
export interface StoredPart {
  readonly part: number;
  readonly size: number;
  readonly tag: string;
}

export interface BlobStorage {
  /** Starts an upload and returns its ID. `expiresAt` is the blob's deadline (ms). */
  startUpload(
    key: string,
    options: { size: number; partSize: number; expiresAt: number },
  ): Promise<string>;
  /** A URL to PUT part `part` (from 1), valid until `expiresAt`, with the part's exact size signed in. */
  signPart(upload: Upload, part: number, expiresAt: number): Promise<string>;
  /** The parts stored so far, by number. Undefined when the upload was completed or removed. */
  listParts(upload: Upload): Promise<StoredPart[] | undefined>;
  /**
   * Joins the parts `listParts` gave into one object. When the upload is gone
   * this may reject or not, by service: list the parts first.
   */
  completeUpload(upload: Upload, parts: readonly StoredPart[]): Promise<void>;
  /** The joined object's size, or undefined when there's none. */
  objectSize(key: string): Promise<number | undefined>;
  /** A URL to GET the object, whole or a byte range, valid until `expiresAt`. */
  signDownload(key: string, expiresAt: number): Promise<string>;
  /** Deletes the object and any upload of it still running. Nothing there is success. */
  remove(key: string): Promise<void>;
  /** The same for everything under a prefix that ends in `/`. */
  removePrefix(prefix: string): Promise<void>;
  /** Keys of the objects and running uploads whose upload started before `before`, in pages. */
  listOlder(before: number): AsyncIterable<string[]>;
}

export const partCountOf = (size: number, partSize: number): number =>
  Math.ceil(size / partSize);

/** Part `part`'s exact size. */
export const partSizeOf = (
  upload: Pick<Upload, 'size' | 'partSize'>,
  part: number,
): number =>
  Math.min(upload.partSize, upload.size - (part - 1) * upload.partSize);

/** An in-memory BlobStorage for unit tests, with the tab's side of it. Never used by a running API. */
export interface MemoryBlobStorage extends BlobStorage {
  /** PUTs to a signed URL and returns the HTTP status storage would give. */
  put(url: string, body: Uint8Array): number;
  /** GETs a signed URL: the status, and the bytes. */
  get(url: string, range?: string): { status: number; body: Uint8Array };
  /** Every key with an object or a running upload. */
  keys(): string[];
  /** From now on every call fails, or works again: storage is down. */
  down(isDown: boolean): void;
}

interface Grant {
  readonly key: string;
  readonly uploadId?: string;
  readonly part?: number;
  readonly size?: number;
  readonly expiresAt: number;
}

export function memoryBlobStorage(clock: Clock = Date.now): MemoryBlobStorage {
  const objects = new Map<string, { body: Uint8Array; startedAt: number }>();
  const uploads = new Map<
    string,
    { key: string; parts: Map<number, Uint8Array>; startedAt: number }
  >();
  const grants = new Map<string, Grant>();
  let isDown = false;

  const check = () => {
    if (isDown) {
      throw new Error('storage down');
    }
  };
  const sign = (grant: Grant): string => {
    const sig = toBase32Lower(randomBytes(16));
    grants.set(sig, grant);
    return `memory://storage/${grant.key}?sig=${sig}`;
  };
  const granted = (url: string): Grant | undefined => {
    const { pathname, searchParams } = new URL(url);
    const grant = grants.get(searchParams.get('sig') ?? '');
    return grant !== undefined &&
      pathname === `/${grant.key}` &&
      clock() < grant.expiresAt
      ? grant
      : undefined;
  };
  const removeWhere = (matches: (key: string) => boolean) => {
    for (const key of [...objects.keys()].filter(matches)) {
      objects.delete(key);
    }
    for (const [id, upload] of [...uploads]) {
      if (matches(upload.key)) {
        uploads.delete(id);
      }
    }
  };

  return {
    async startUpload(key) {
      check();
      const id = toBase32Lower(randomBytes(16));
      uploads.set(id, { key, parts: new Map(), startedAt: clock() });
      return id;
    },
    async signPart(upload, part, expiresAt) {
      check();
      return sign({
        key: upload.key,
        uploadId: upload.uploadId,
        part,
        size: partSizeOf(upload, part),
        expiresAt,
      });
    },
    async listParts(upload) {
      check();
      const found = uploads.get(upload.uploadId);
      return (
        found &&
        [...found.parts]
          .map(([part, body]) => ({ part, size: body.length, tag: '' }))
          .sort((a, b) => a.part - b.part)
      );
    },
    async completeUpload(upload, parts) {
      check();
      const found = uploads.get(upload.uploadId);
      if (found === undefined) {
        throw new Error('No such upload');
      }
      const body = Buffer.concat(
        parts.map((p) => found.parts.get(p.part) ?? new Uint8Array()),
      );
      uploads.delete(upload.uploadId);
      objects.set(upload.key, {
        body: new Uint8Array(body),
        startedAt: found.startedAt,
      });
    },
    async objectSize(key) {
      check();
      return objects.get(key)?.body.length;
    },
    async signDownload(key, expiresAt) {
      check();
      return sign({ key, expiresAt });
    },
    async remove(key) {
      check();
      removeWhere((k) => k === key);
    },
    async removePrefix(prefix) {
      check();
      removeWhere((k) => k.startsWith(prefix));
    },
    async *listOlder(before) {
      check();
      const old = [
        ...[...objects].map(([key, o]) => ({ key, startedAt: o.startedAt })),
        ...uploads.values(),
      ].filter((x) => x.startedAt < before);
      if (old.length > 0) {
        yield [...new Set(old.map((x) => x.key))];
      }
    },

    put(url, body) {
      const grant = granted(url);
      if (grant?.part === undefined) {
        return 403;
      }
      if (body.length !== grant.size) {
        return 400;
      }
      const upload = uploads.get(grant.uploadId!);
      if (upload === undefined) {
        return 404;
      }
      upload.parts.set(grant.part, new Uint8Array(body));
      return 200;
    },
    get(url, range) {
      const grant = granted(url);
      const none = new Uint8Array();
      if (grant === undefined || grant.part !== undefined) {
        return { status: 403, body: none };
      }
      const body = objects.get(grant.key)?.body;
      if (body === undefined) {
        return { status: 404, body: none };
      }
      const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? '');
      return match === null
        ? { status: 200, body: new Uint8Array(body) }
        : {
            status: 206,
            body: body.slice(Number(match[1]), Number(match[2]) + 1),
          };
    },
    keys: () =>
      [
        ...new Set([
          ...objects.keys(),
          ...[...uploads.values()].map((u) => u.key),
        ]),
      ].sort(),
    down(value) {
      isDown = value;
    },
  };
}
