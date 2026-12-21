import type { ServerConfig } from '@clipboard/config/server';
import { randomBytes } from '@clipboard/crypto';
import { access, constants, mkdir } from 'node:fs/promises';
import { BLOB_ROOT, type BlobStorage } from '../stores/storage';
import { DIR_MODE, DiskStorage } from './disk';
import { type BlobRoutes, diskRoutes } from './diskRoutes';
import { gcsStorage } from './gcs';
import { s3Storage } from './s3';

/** The storage STORAGE_DRIVER names and, with `disk`, what serves its URLs. */
export async function openStorage(
  config: ServerConfig['storage'],
): Promise<{ storage: BlobStorage; blobRoutes?: BlobRoutes }> {
  switch (config.driver) {
    case 'disk': {
      // A folder the API can't make or write to should stop it now, not at the
      // first upload.
      await mkdir(config.diskPath, { recursive: true, mode: DIR_MODE });
      await access(config.diskPath, constants.W_OK | constants.X_OK);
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
    case 's3': {
      const storage = s3Storage(config);
      // Signing is done here, not by storage: with no region or no keys to be
      // found, it fails now.
      await storage.signDownload(BLOB_ROOT, Date.now() + 1000);
      return { storage };
    }
    case 'gcs':
      return { storage: gcsStorage(config) };
  }
}
