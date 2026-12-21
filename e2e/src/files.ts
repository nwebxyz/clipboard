import { test } from '@playwright/test';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { dirname } from 'node:path';

export const KiB = 1024;
export const MiB = 1024 * KiB;

/** Where the plaintext marker repeats in a file `makeFile` writes. */
const MARKER_EVERY = 64 * KiB;
const CHUNK = MiB;

/** A file a test sends, with what's needed to check what comes back. */
export interface SourceFile {
  readonly path: string;
  readonly name: string;
  readonly size: number;
  readonly sha256: string;
  /**
   * Plain ASCII written at the start of the file and every 64 KiB: storage
   * holding these bytes would hold plaintext.
   */
  readonly marker: string;
}

/** A new marker: 32 characters no encrypted blob would contain. */
export const newMarker = (): string =>
  `SMOKE-PLAINTEXT-${randomBytes(8).toString('hex')}`;

/**
 * Writes `size` random bytes named `name` into the running test's output
 * folder, with a fresh marker at the start and every 64 KiB.
 */
export async function makeFile(
  name: string,
  size: number,
): Promise<SourceFile> {
  const path = test.info().outputPath('files', name);
  await mkdir(dirname(path), { recursive: true });
  const marker = newMarker();
  const markerBytes = Buffer.from(marker, 'ascii');
  const hash = createHash('sha256');
  const file = await open(path, 'w');
  try {
    for (let offset = 0; offset < size; offset += CHUNK) {
      const chunk = randomBytes(Math.min(CHUNK, size - offset));
      for (let at = 0; at < chunk.length; at += MARKER_EVERY) {
        markerBytes.copy(
          chunk,
          at,
          0,
          Math.min(markerBytes.length, chunk.length - at),
        );
      }
      hash.update(chunk);
      await file.write(chunk);
    }
  } finally {
    await file.close();
  }
  return { path, name, size, sha256: hash.digest('hex'), marker };
}

export async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}
