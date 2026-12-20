import type { StorageConfig } from '@clipboard/config/server';
import { Storage } from '@google-cloud/storage';
import { XMLParser } from 'fast-xml-parser';
import { GoogleAuth } from 'google-auth-library';
import {
  BLOB_ROOT,
  type BlobStorage,
  checkBlobPrefix,
  partSizeOf,
  type StoredPart,
} from '../stores/storage';
import {
  limiter,
  STORAGE_CALL_TIMEOUT,
  STORAGE_CALLS_AT_ONCE,
} from './limiter';

/*
 * STORAGE_DRIVER=gcs: Google Cloud Storage, with the credentials Google's
 * libraries find in the environment. Google's library signs, lists and
 * deletes; multipart uploads are only in the XML API, which it doesn't cover.
 * Tested against a stand-in (testing/bucketStub.ts), not yet a real bucket.
 *
 * Without a key file (on Cloud Run, for example) each signature is a call to
 * Google, so only so many run at once.
 *
 * Each blob carries its deadline as its Custom-Time, for a lifecycle rule
 * that backs the API up.
 */

const SCOPE = 'https://www.googleapis.com/auth/cloud-platform';

/** An element that isn't there, is there once, or many times. */
type Many<T> = T | T[] | undefined;
const many = <T>(value: Many<T>): T[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];

interface RunningUpload {
  readonly Key: string;
  readonly UploadId: string;
  readonly Initiated: string;
}

// Values stay text: an upload ID or a tag of digits isn't a number.
const parser = new XMLParser({ parseTagValue: false });

const statusOf = (err: unknown): number | undefined => {
  const e = err as {
    status?: number;
    code?: number | string;
    response?: { status?: number };
  };
  return e.response?.status ?? e.status ?? Number(e.code);
};

export function gcsStorage(
  config: Extract<StorageConfig, { driver: 'gcs' }>,
  options: {
    /** For tests: another address, and credentials that aren't the environment's. */
    readonly endpoint?: string;
    readonly auth?: GoogleAuth;
    readonly callTimeout?: number;
  } = {},
): BlobStorage {
  const auth = options.auth ?? new GoogleAuth({ scopes: SCOPE });
  const timeout = options.callTimeout ?? STORAGE_CALL_TIMEOUT;
  const storage = new Storage({
    timeout,
    authClient: auth,
    ...(options.endpoint === undefined
      ? {}
      : { apiEndpoint: options.endpoint, useAuthWithCustomEndpoint: true }),
  });
  const bucket = storage.bucket(config.bucket);
  const limited = limiter(STORAGE_CALLS_AT_ONCE);

  /** One XML API call. `key` is empty for the bucket itself. */
  async function xml(
    method: 'GET' | 'POST' | 'DELETE',
    key: string,
    query: Record<string, string>,
    extra: { headers?: Record<string, string>; body?: string } = {},
  ): Promise<Record<string, unknown>> {
    const path = key === '' ? config.bucket : `${config.bucket}/${key}`;
    const res = await auth.request<string>({
      url: `${storage.apiEndpoint}/${path}?${new URLSearchParams(query)}`,
      method,
      responseType: 'text',
      timeout,
      retry: method !== 'POST',
      ...extra,
    });
    return (parser.parse(res.data || '<None/>') ?? {}) as Record<
      string,
      unknown
    >;
  }

  async function* runningUploads(
    prefix: string,
  ): AsyncGenerator<RunningUpload[]> {
    let after: Record<string, string> = {};
    for (;;) {
      const { ListMultipartUploadsResult: page } = (await xml('GET', '', {
        uploads: '',
        prefix,
        ...after,
      })) as {
        ListMultipartUploadsResult: {
          IsTruncated?: string;
          NextKeyMarker?: string;
          NextUploadIdMarker?: string;
          Upload?: Many<RunningUpload>;
        };
      };
      yield many(page.Upload);
      if (page.IsTruncated !== 'true' || page.NextKeyMarker === undefined) {
        return;
      }
      after = {
        'key-marker': page.NextKeyMarker,
        'upload-id-marker': page.NextUploadIdMarker ?? '',
      };
    }
  }

  async function abortUploads(
    prefix: string,
    matches: (key: string) => boolean,
  ): Promise<void> {
    for await (const uploads of runningUploads(prefix)) {
      await Promise.all(
        uploads
          .filter((u) => matches(u.Key))
          .map((u) =>
            limited(async () => {
              try {
                await xml('DELETE', u.Key, { uploadId: u.UploadId });
              } catch (err) {
                if (statusOf(err) !== 404) {
                  throw err;
                }
              }
            }),
          ),
      );
    }
  }

  async function* objects(prefix: string) {
    let pageToken: string | undefined;
    do {
      const [files, next] = await bucket.getFiles({
        prefix,
        autoPaginate: false,
        ...(pageToken === undefined ? {} : { pageToken }),
      });
      yield files;
      pageToken = (next as { pageToken?: string } | null)?.pageToken;
    } while (pageToken !== undefined);
  }

  const deleteObject = (key: string) =>
    limited(() => bucket.file(key).delete({ ignoreNotFound: true }));

  return {
    async startUpload(key, { expiresAt }) {
      const { InitiateMultipartUploadResult: result } = (await xml(
        'POST',
        key,
        { uploads: '' },
        {
          headers: {
            'content-type': 'application/octet-stream',
            'x-goog-custom-time': new Date(expiresAt).toISOString(),
          },
        },
      )) as { InitiateMultipartUploadResult?: { UploadId?: string } };
      if (result?.UploadId === undefined) {
        throw new Error('Storage started an upload without an ID');
      }
      return result.UploadId;
    },

    async signPart(upload, part, expiresAt) {
      const [url] = await limited(() =>
        bucket.file(upload.key).getSignedUrl({
          version: 'v4',
          action: 'write',
          expires: expiresAt,
          queryParams: {
            partNumber: String(part),
            uploadId: upload.uploadId,
          },
          extensionHeaders: {
            'content-length': String(partSizeOf(upload, part)),
          },
        }),
      );
      return url;
    },

    async listParts(upload) {
      const parts: StoredPart[] = [];
      let after: Record<string, string> = {};
      for (;;) {
        let answer;
        try {
          answer = await xml('GET', upload.key, {
            uploadId: upload.uploadId,
            ...after,
          });
        } catch (err) {
          if (statusOf(err) === 404) {
            return undefined;
          }
          throw err;
        }
        const { ListPartsResult: page } = answer as {
          ListPartsResult: {
            IsTruncated?: string;
            NextPartNumberMarker?: string;
            Part?: Many<{ PartNumber: string; Size: string; ETag: string }>;
          };
        };
        for (const p of many(page.Part)) {
          parts.push({
            part: Number(p.PartNumber),
            size: Number(p.Size),
            tag: p.ETag,
          });
        }
        if (
          page.IsTruncated !== 'true' ||
          page.NextPartNumberMarker === undefined
        ) {
          return parts;
        }
        after = { 'part-number-marker': page.NextPartNumberMarker };
      }
    },

    async completeUpload(upload, parts) {
      const list = parts
        .map(
          (p) =>
            `<Part><PartNumber>${p.part}</PartNumber><ETag>${escapeXml(p.tag)}</ETag></Part>`,
        )
        .join('');
      await xml(
        'POST',
        upload.key,
        { uploadId: upload.uploadId },
        {
          headers: { 'content-type': 'application/xml' },
          body: `<CompleteMultipartUpload>${list}</CompleteMultipartUpload>`,
        },
      );
    },

    async objectSize(key) {
      try {
        const [metadata] = await bucket.file(key).getMetadata();
        return Number(metadata.size);
      } catch (err) {
        if (statusOf(err) === 404) {
          return undefined;
        }
        throw err;
      }
    },

    async signDownload(key, expiresAt) {
      const [url] = await limited(() =>
        bucket
          .file(key)
          .getSignedUrl({ version: 'v4', action: 'read', expires: expiresAt }),
      );
      return url;
    },

    async remove(key) {
      // The upload first: while it's there, it could still become the object.
      await abortUploads(key, (k) => k === key);
      await deleteObject(key);
    },

    async removePrefix(prefix) {
      checkBlobPrefix(prefix);
      await abortUploads(prefix, () => true);
      for await (const files of objects(prefix)) {
        await Promise.all(files.map((f) => deleteObject(f.name)));
      }
    },

    async *listOlder(before) {
      const isOld = (at: string | undefined) =>
        at !== undefined && Date.parse(at) < before;
      for await (const files of objects(BLOB_ROOT)) {
        const old = files.filter((f) => isOld(f.metadata.timeCreated));
        if (old.length > 0) {
          yield old.map((f) => f.name);
        }
      }
      for await (const uploads of runningUploads(BLOB_ROOT)) {
        const old = uploads.filter((u) => isOld(u.Initiated));
        if (old.length > 0) {
          yield old.map((u) => u.Key);
        }
      }
    },
  };
}

const escapeXml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
