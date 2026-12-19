import type { ServerConfig } from '@clipboard/config/server';
import { randomBytes } from '@clipboard/crypto';
import { mkdir } from 'node:fs/promises';
import type { BlobStorage } from '../stores/storage';
import { DiskStorage } from './disk';
import { type BlobRoutes, diskRoutes } from './diskRoutes';
import { gcsStorage } from './gcs';
import { s3Storage } from './s3';

/** The storage STORAGE_DRIVER names and, with `disk`, what serves its URLs. */
export async function openStorage(
  config: ServerConfig['storage'],
): Promise<{ storage: BlobStorage; blobRoutes?: BlobRoutes }> {
  switch (config.driver) {
    case 'disk': {
      // A folder the API can't make should stop it now, not at the first upload.
      await mkdir(config.diskPath, { recursive: true });
      const storage = new DiskStorage({
        path: config.diskPath,
        publicUrl: config.publicUrl,
        secret:
          config.signingSecret === undefined
            ? randomBytes(32)
            : new TextEncoder().encode(config.signingSecret),
      });
      return { storage, blobRoutes: diskRoutes(storage) };
    }
    case 's3':
      return { storage: s3Storage(config) };
    case 'gcs':
      return { storage: gcsStorage(config) };
  }
}
