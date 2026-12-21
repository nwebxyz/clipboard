import { randomBytes, toBase32Lower } from '@clipboard/crypto';
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  type FileHandle,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Clock } from '../stores/presence';
import {
  BLOB_ROOT,
  type BlobStorage,
  checkBlobPrefix,
  partSizeOf,
  type StoredPart,
  type Upload,
} from '../stores/storage';

/*
 * Blobs on a local disk (STORAGE_DRIVER=disk, one API instance only). Under
 * STORAGE_DISK_PATH:
 *
 *   objects/<key>                   a joined blob
 *   uploads/<key>/<upload>/data     an upload, each part at its own offset
 *   uploads/<key>/<upload>/<part>   a stored part: holds its size
 *   uploads/<key>/<upload>/started  its time is when the upload started
 *
 * Parts go straight to their place in one file, so joining them is a rename:
 * no second copy of a 10 GB blob. A part's marker goes before its bytes are
 * written and comes back after the last one, so a part cut off halfway counts
 * as missing. An object keeps its upload's start time, which is what the last
 * pass by age goes by. A part still being sent when its upload is joined goes on
 * writing to the blob: only its uploader can do that, to an item of its own.
 *
 * The API serves the signed URLs itself (diskRoutes.ts). They're signed with
 * HMAC-SHA-256 over everything they say.
 */

/** Where the API serves blobs: `<API_PUBLIC_URL>/blobs/<key>?…`. */
export const BLOB_ROUTE = '/blobs/';

/**
 * Everything stored here is bytes someone else chose. Only the API's own user
 * may read or list it, and none of it can be run: folders 700, files 600.
 */
export const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

const KEY = /^clipboards\/[a-z2-7]{26}\/[a-z2-7]{26}$/;
const ID = /^[a-z2-7]{26}$/;

/** What a signed URL allows. */
export type DiskGrant =
  | {
      readonly method: 'PUT';
      readonly key: string;
      readonly uploadId: string;
      readonly part: number;
      readonly offset: number;
      readonly size: number;
      readonly expiresAt: number;
    }
  | {
      readonly method: 'GET';
      readonly key: string;
      readonly expiresAt: number;
    };

/** The files are gone: the upload was completed or removed, or the blob deleted. */
export const isGone = (err: unknown): boolean =>
  (err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';

export class DiskStorage implements BlobStorage {
  private readonly clock: Clock;

  constructor(
    private readonly options: {
      /** STORAGE_DISK_PATH. */
      readonly path: string;
      /** API_PUBLIC_URL, without a `/` at the end. */
      readonly publicUrl: string;
      readonly secret: Uint8Array;
      readonly clock?: Clock;
    },
  ) {
    this.clock = options.clock ?? Date.now;
  }

  async startUpload(key: string, o: { size: number }): Promise<string> {
    const uploadId = toBase32Lower(randomBytes(16));
    const dir = this.uploadDir(key, uploadId);
    await mkdir(dir, { recursive: true, mode: DIR_MODE });
    const data = await open(join(dir, 'data'), 'w', FILE_MODE);
    try {
      await data.truncate(o.size);
    } finally {
      await data.close();
    }
    const started = join(dir, 'started');
    await writeFile(started, '', { mode: FILE_MODE });
    const at = new Date(this.clock());
    await utimes(started, at, at);
    return uploadId;
  }

  async signPart(
    upload: Upload,
    part: number,
    expiresAt: number,
  ): Promise<string> {
    return this.sign({
      method: 'PUT',
      key: upload.key,
      uploadId: upload.uploadId,
      part,
      offset: (part - 1) * upload.partSize,
      size: partSizeOf(upload, part),
      expiresAt,
    });
  }

  async listParts(upload: Upload): Promise<StoredPart[] | undefined> {
    const dir = this.uploadDir(upload.key, upload.uploadId);
    try {
      const files = await readdir(dir);
      if (!files.includes('data')) {
        // Joined, but the API died before it cleaned up.
        return undefined;
      }
      const parts = await Promise.all(
        files
          .filter((name) => /^\d+$/.test(name))
          .map(async (name) => {
            const size = await readFile(join(dir, name), 'utf8').catch(
              (err: unknown) => {
                // Being sent again right now.
                if (isGone(err)) {
                  return '';
                }
                throw err;
              },
            );
            return { part: Number(name), size: Number(size), tag: '' };
          }),
      );
      return parts.filter((p) => p.size > 0).sort((a, b) => a.part - b.part);
    } catch (err) {
      if (isGone(err)) {
        return undefined;
      }
      throw err;
    }
  }

  async completeUpload(upload: Upload): Promise<void> {
    const dir = this.uploadDir(upload.key, upload.uploadId);
    const object = this.objectPath(upload.key);
    const { mtime } = await stat(join(dir, 'started'));
    await mkdir(dirname(object), { recursive: true, mode: DIR_MODE });
    await utimes(join(dir, 'data'), mtime, mtime);
    await rename(join(dir, 'data'), object);
    await rm(dir, { recursive: true, force: true });
  }

  async objectSize(key: string): Promise<number | undefined> {
    try {
      return (await stat(this.objectPath(key))).size;
    } catch (err) {
      if (isGone(err)) {
        return undefined;
      }
      throw err;
    }
  }

  async signDownload(key: string, expiresAt: number): Promise<string> {
    return this.sign({ method: 'GET', key, expiresAt });
  }

  async remove(key: string): Promise<void> {
    // The upload first: while it's there, it could still become the object.
    await rm(this.uploadsPath(key), { recursive: true, force: true });
    await rm(this.objectPath(key), { force: true });
  }

  async removePrefix(prefix: string): Promise<void> {
    checkBlobPrefix(prefix);
    const { path } = this.options;
    await rm(join(path, 'uploads', prefix), { recursive: true, force: true });
    await rm(join(path, 'objects', prefix), { recursive: true, force: true });
  }

  async *listOlder(before: number): AsyncGenerator<string[]> {
    const { path } = this.options;
    for (const kind of ['objects', 'uploads'] as const) {
      const root = join(path, kind, BLOB_ROOT);
      for (const clipboardId of await names(root)) {
        const old: string[] = [];
        for (const itemId of await names(join(root, clipboardId))) {
          const key = `${BLOB_ROOT}${clipboardId}/${itemId}`;
          if (KEY.test(key) && (await this.startedBefore(kind, key, before))) {
            old.push(key);
          }
        }
        if (old.length > 0) {
          yield old;
        }
      }
    }
  }

  private async startedBefore(
    kind: 'objects' | 'uploads',
    key: string,
    before: number,
  ): Promise<boolean> {
    const files =
      kind === 'objects'
        ? [this.objectPath(key)]
        : (await names(this.uploadsPath(key))).map((id) =>
            join(this.uploadsPath(key), id, 'started'),
          );
    for (const file of files) {
      try {
        if ((await stat(file)).mtimeMs < before) {
          return true;
        }
      } catch (err) {
        if (!isGone(err)) {
          throw err;
        }
      }
    }
    return false;
  }

  // ── The tab's side (diskRoutes.ts) ───────────────────────────────────────

  /**
   * Writes one part from `body`. False when the body ended early or held too
   * much: the part then counts as missing. Rejects with a "gone" error when
   * the upload was completed or removed.
   */
  async writePart(
    grant: Extract<DiskGrant, { method: 'PUT' }>,
    body: AsyncIterable<Uint8Array>,
  ): Promise<boolean> {
    const dir = this.uploadDir(grant.key, grant.uploadId);
    const marker = join(dir, String(grant.part));
    const data = await open(join(dir, 'data'), 'r+');
    try {
      await rm(marker, { force: true });
      let written = 0;
      for await (const chunk of body) {
        if (written + chunk.length > grant.size) {
          return false;
        }
        await writeAll(data, chunk, grant.offset + written);
        written += chunk.length;
      }
      if (written !== grant.size) {
        return false;
      }
    } finally {
      await data.close();
    }
    await writeFile(marker, String(grant.size), { mode: FILE_MODE });
    return true;
  }

  /** The blob, open for reading. Deleting it meanwhile doesn't end the read. */
  async openObject(key: string): Promise<FileHandle> {
    return open(this.objectPath(key), 'r');
  }

  // ── Signed URLs ──────────────────────────────────────────────────────────

  private sign(grant: DiskGrant): string {
    const query = new URLSearchParams(
      grant.method === 'PUT'
        ? {
            upload: grant.uploadId,
            part: String(grant.part),
            offset: String(grant.offset),
            size: String(grant.size),
            expires: String(grant.expiresAt),
          }
        : { expires: String(grant.expiresAt) },
    );
    query.set('sig', this.signature(grant).toString('base64url'));
    return `${this.options.publicUrl}${BLOB_ROUTE}${grant.key}?${query}`;
  }

  /** What a request's URL allows, or undefined when its signature is wrong or it has expired. */
  verify(
    method: string | undefined,
    key: string,
    query: URLSearchParams,
  ): DiskGrant | undefined {
    const number = (name: string) => {
      const text = query.get(name) ?? '';
      return /^\d{1,16}$/.test(text) ? Number(text) : NaN;
    };
    const expiresAt = number('expires');
    const uploadId = query.get('upload') ?? '';
    const grant: DiskGrant | undefined =
      method === 'GET'
        ? { method, key, expiresAt }
        : method === 'PUT' && ID.test(uploadId)
          ? {
              method,
              key,
              uploadId,
              part: number('part'),
              offset: number('offset'),
              size: number('size'),
              expiresAt,
            }
          : undefined;
    if (grant === undefined || !KEY.test(key)) {
      return undefined;
    }
    const expected = this.signature(grant);
    const given = Buffer.from(query.get('sig') ?? '', 'base64url');
    return given.length === expected.length &&
      timingSafeEqual(given, expected) &&
      this.clock() < expiresAt
      ? grant
      : undefined;
  }

  private signature(grant: DiskGrant): Buffer {
    const said =
      grant.method === 'PUT'
        ? [
            grant.method,
            grant.key,
            grant.uploadId,
            grant.part,
            grant.offset,
            grant.size,
            grant.expiresAt,
          ]
        : [grant.method, grant.key, grant.expiresAt];
    return createHmac('sha256', this.options.secret)
      .update(JSON.stringify(said))
      .digest();
  }

  // ── Paths ────────────────────────────────────────────────────────────────

  private objectPath(key: string): string {
    return join(this.options.path, 'objects', checkedKey(key));
  }

  private uploadsPath(key: string): string {
    return join(this.options.path, 'uploads', checkedKey(key));
  }

  private uploadDir(key: string, uploadId: string): string {
    if (!ID.test(uploadId)) {
      throw new Error('Not an upload ID');
    }
    return join(this.uploadsPath(key), uploadId);
  }
}

/** Keys become paths: only the shape the API makes gets through. */
function checkedKey(key: string): string {
  if (!KEY.test(key)) {
    throw new Error('Not a blob key');
  }
  return key;
}

/** The names in a folder, none when it isn't there. */
async function names(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (err) {
    if (isGone(err)) {
      return [];
    }
    throw err;
  }
}

async function writeAll(
  file: FileHandle,
  bytes: Uint8Array,
  position: number,
): Promise<void> {
  let done = 0;
  while (done < bytes.length) {
    const { bytesWritten } = await file.write(
      bytes,
      done,
      bytes.length - done,
      position + done,
    );
    done += bytesWritten;
  }
}
