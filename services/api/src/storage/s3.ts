import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  ListPartsCommand,
  type MultipartUpload,
  paginateListObjectsV2,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { StorageConfig } from '@clipboard/config/server';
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
 * STORAGE_DRIVER=s3: AWS S3 or any service that speaks its protocol. With
 * S3_ENDPOINT, the bucket goes in the path (services on one host name can't
 * put it in the host) and the region may be left out. The operator creates
 * the bucket and its CORS and lifecycle rules.
 *
 * Objects are deleted one by one: not every S3-compatible service has the
 * call that deletes many, and it reports failures inside a success.
 */

/** What services with no regions of their own expect in a signature. */
const DEFAULT_REGION = 'us-east-1';

const isNamed = (err: unknown, ...names: string[]): boolean =>
  err instanceof Error && names.includes(err.name);

/** Whole seconds until `expiresAt`; the services count in seconds, from 1. */
const secondsUntil = (expiresAt: number): number =>
  Math.max(1, Math.floor((expiresAt - Date.now()) / 1000));

export function s3Storage(
  config: Extract<StorageConfig, { driver: 's3' }>,
  options: { readonly callTimeout?: number } = {},
): BlobStorage {
  const { bucket: Bucket, endpoint, accessKeyId, secretAccessKey } = config;
  const region =
    config.region ?? (endpoint === undefined ? undefined : DEFAULT_REGION);
  const callTimeout = options.callTimeout ?? STORAGE_CALL_TIMEOUT;
  const client = new S3Client({
    requestHandler: {
      connectionTimeout: callTimeout,
      socketTimeout: callTimeout,
    },
    ...(endpoint === undefined ? {} : { endpoint, forcePathStyle: true }),
    ...(region === undefined ? {} : { region }),
    // Without keys, the SDK looks where AWS tools do (its environment
    // variables, the machine's role).
    ...(accessKeyId === undefined || secretAccessKey === undefined
      ? {}
      : { credentials: { accessKeyId, secretAccessKey } }),
    // By default the SDK signs a checksum into every URL, which a browser
    // sending plain bytes doesn't have.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  const limited = limiter(STORAGE_CALLS_AT_ONCE);

  async function* runningUploads(
    prefix: string,
  ): AsyncGenerator<MultipartUpload[]> {
    let after: { KeyMarker?: string; UploadIdMarker?: string } = {};
    for (;;) {
      const page = await client.send(
        new ListMultipartUploadsCommand({ Bucket, Prefix: prefix, ...after }),
      );
      yield page.Uploads ?? [];
      if (page.IsTruncated !== true || page.NextKeyMarker === undefined) {
        return;
      }
      after = {
        KeyMarker: page.NextKeyMarker,
        UploadIdMarker: page.NextUploadIdMarker,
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
          .filter(({ Key }) => Key !== undefined && matches(Key))
          .map(({ Key, UploadId }) =>
            limited(async () => {
              try {
                await client.send(
                  new AbortMultipartUploadCommand({ Bucket, Key, UploadId }),
                );
              } catch (err) {
                if (!isNamed(err, 'NoSuchUpload')) {
                  throw err;
                }
              }
            }),
          ),
      );
    }
  }

  const deleteObject = (Key: string) =>
    limited(() => client.send(new DeleteObjectCommand({ Bucket, Key })));

  return {
    async startUpload(Key) {
      const { UploadId } = await client.send(
        new CreateMultipartUploadCommand({
          Bucket,
          Key,
          ContentType: 'application/octet-stream',
        }),
      );
      if (UploadId === undefined) {
        throw new Error('Storage started an upload without an ID');
      }
      return UploadId;
    },

    async signPart(upload, part, expiresAt) {
      return getSignedUrl(
        client,
        new UploadPartCommand({
          Bucket,
          Key: upload.key,
          UploadId: upload.uploadId,
          PartNumber: part,
          ContentLength: partSizeOf(upload, part),
        }),
        {
          expiresIn: secondsUntil(expiresAt),
          // Signed, so storage refuses a part of any other size.
          signableHeaders: new Set(['host', 'content-length']),
        },
      );
    },

    async listParts(upload) {
      const parts: StoredPart[] = [];
      const { key: Key, uploadId: UploadId } = upload;
      let after: { PartNumberMarker?: string } = {};
      try {
        // Not the SDK's paginator: it goes by the marker alone, and MinIO
        // sends a 0 on the last page, so it would start over without end.
        for (;;) {
          const page = await client.send(
            new ListPartsCommand({ Bucket, Key, UploadId, ...after }),
          );
          for (const p of page.Parts ?? []) {
            parts.push({
              part: p.PartNumber ?? 0,
              size: p.Size ?? 0,
              tag: p.ETag ?? '',
            });
          }
          if (
            page.IsTruncated !== true ||
            page.NextPartNumberMarker === undefined
          ) {
            return parts;
          }
          after = { PartNumberMarker: page.NextPartNumberMarker };
        }
      } catch (err) {
        if (isNamed(err, 'NoSuchUpload')) {
          return undefined;
        }
        throw err;
      }
    },

    async completeUpload(upload, parts) {
      await client.send(
        new CompleteMultipartUploadCommand({
          Bucket,
          Key: upload.key,
          UploadId: upload.uploadId,
          MultipartUpload: {
            Parts: parts.map((p) => ({ PartNumber: p.part, ETag: p.tag })),
          },
        }),
      );
    },

    async objectSize(Key) {
      try {
        const head = await client.send(new HeadObjectCommand({ Bucket, Key }));
        return head.ContentLength;
      } catch (err) {
        if (isNamed(err, 'NotFound', 'NoSuchKey')) {
          return undefined;
        }
        throw err;
      }
    },

    async signDownload(Key, expiresAt) {
      return getSignedUrl(client, new GetObjectCommand({ Bucket, Key }), {
        expiresIn: secondsUntil(expiresAt),
      });
    },

    async remove(key) {
      // The upload first: while it's there, it could still become the object.
      await abortUploads(key, (k) => k === key);
      await deleteObject(key);
    },

    async removePrefix(prefix) {
      checkBlobPrefix(prefix);
      await abortUploads(prefix, () => true);
      const pages = paginateListObjectsV2(
        { client },
        { Bucket, Prefix: prefix },
      );
      for await (const page of pages) {
        await Promise.all(
          (page.Contents ?? []).map((o) => deleteObject(o.Key!)),
        );
      }
    },

    async *listOlder(before) {
      const isOld = (at: Date | undefined) =>
        at !== undefined && at.getTime() < before;
      const pages = paginateListObjectsV2(
        { client },
        { Bucket, Prefix: BLOB_ROOT },
      );
      for await (const page of pages) {
        const old = (page.Contents ?? []).filter((o) => isOld(o.LastModified));
        if (old.length > 0) {
          yield old.map((o) => o.Key!);
        }
      }
      for await (const uploads of runningUploads(BLOB_ROOT)) {
        const old = uploads.filter((u) => isOld(u.Initiated));
        if (old.length > 0) {
          yield old.map((u) => u.Key!);
        }
      }
    },
  };
}
