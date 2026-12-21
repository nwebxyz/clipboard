import { mkdir, mkdtemp, readdir, rename, rm, stat } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { log } from '../log';
import { blobKey, type Upload } from '../stores/storage';
import {
  blobStorageContract,
  httpTab,
  newId,
  randomBytes,
} from '../testing/blobStorageContract';
import { startTestApi, TEST_IP_HEADER, type TestApi } from '../testing/harness';
import { DiskStorage } from './disk';
import { type BlobRoutes, diskRoutes, rangeOf } from './diskRoutes';

/*
 * STORAGE_DRIVER=disk over real HTTP: the API's own server, with the blobs in
 * a temporary folder.
 */

const soon = () => Date.now() + 60_000;
const APP = 'https://app.example';

async function openDisk(env: Record<string, string> = {}) {
  const path = await mkdtemp(join(tmpdir(), 'clipboard-disk-'));
  // The address is known once the server listens, and the server needs the routes.
  const served: { routes?: BlobRoutes } = {};
  const api: TestApi = await startTestApi({
    env: { CORS_ORIGINS: APP, ...env },
    blobRoutes: (req, res) => served.routes?.(req, res),
  });
  const disk = new DiskStorage({
    path,
    publicUrl: api.url,
    secret: randomBytes(32),
  });
  served.routes = diskRoutes(disk);
  return {
    api,
    disk,
    path,
    close: async () => {
      await api.close();
      await rm(path, { recursive: true, force: true });
    },
  };
}

blobStorageContract('disk', async () => {
  const { disk, close } = await openDisk();
  return { storage: disk, ...httpTab, close };
});

describe('disk', () => {
  let t: Awaited<ReturnType<typeof openDisk>>;
  beforeEach(async () => {
    t = await openDisk({ BLOCKED_IPS: '203.0.113.7' });
  });
  afterEach(() => t.close());

  async function start(size: number, partSize = 1024 ** 2): Promise<Upload> {
    const key = blobKey(newId(), newId());
    const uploadId = await t.disk.startUpload(key, { size });
    return { key, uploadId, size, partSize };
  }

  async function stored(body: Uint8Array): Promise<Upload> {
    const upload = await start(body.length);
    const url = await t.disk.signPart(upload, 1, soon());
    expect(await httpTab.put(url, body)).toBe(200);
    await t.disk.completeUpload(upload);
    return upload;
  }

  test('a part cut off halfway counts as missing, and can be sent again', async () => {
    const body = randomBytes(200_000);
    const upload = await start(body.length);
    const url = new URL(await t.disk.signPart(upload, 1, soon()));
    expect(await httpTab.put(url.href, body)).toBe(200);
    expect(await t.disk.listParts(upload)).toHaveLength(1);

    // Sent again, and the connection drops after half of it: no error of ours.
    const logged = vi.spyOn(log, 'error');
    await new Promise<void>((resolve, reject) => {
      const socket = connect(Number(url.port), url.hostname, () => {
        socket.write(
          `PUT ${url.pathname}${url.search} HTTP/1.1\r\nHost: ${url.host}\r\nContent-Length: ${body.length}\r\n\r\n`,
        );
        socket.write(body.slice(0, 100_000), () => {
          setTimeout(() => socket.destroy(), 50);
        });
      });
      socket.on('close', () => resolve());
      socket.on('error', reject);
    });
    await expect.poll(() => t.disk.listParts(upload)).toEqual([]);

    expect(await httpTab.put(url.href, body)).toBe(200);
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
    await t.disk.completeUpload(upload);
    const got = await httpTab.get(
      await t.disk.signDownload(upload.key, soon()),
    );
    expect(Buffer.compare(got.body, body)).toBe(0);
  });

  test('a disk that fails is logged, and the tab gets a 500', async () => {
    const body = randomBytes(1_000_000);
    const upload = await start(body.length);
    const url = await t.disk.signPart(upload, 1, soon());
    const logged = vi.spyOn(log, 'error').mockImplementation(() => {});
    vi.spyOn(t.disk, 'writePart').mockImplementationOnce(async (_, parts) => {
      for await (const _chunk of parts) {
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      }
      return true;
    });
    expect(await httpTab.put(url, body)).toBe(500);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(upload.key);

    // Halfway through a download it's too late for a status.
    await httpTab.put(url, body);
    await t.disk.completeUpload(upload);
    const file = await t.disk.openObject(upload.key);
    vi.spyOn(file, 'createReadStream').mockImplementation(
      () =>
        Readable.from(
          (async function* () {
            yield body.slice(0, 1000);
            throw Object.assign(new Error('bad sector'), { code: 'EIO' });
          })(),
        ) as ReturnType<typeof file.createReadStream>,
    );
    vi.spyOn(t.disk, 'openObject').mockResolvedValueOnce(file);
    const download = await t.disk.signDownload(upload.key, soon());
    await expect(httpTab.get(download)).rejects.toThrow();
    await vi.waitFor(() => expect(logged).toHaveBeenCalledTimes(2));
    logged.mockRestore();
  });

  test('an upload the API joined just before it died counts as gone', async () => {
    const upload = await start(5);
    await httpTab.put(await t.disk.signPart(upload, 1, soon()), randomBytes(5));
    const dir = join(t.path, 'uploads', upload.key, upload.uploadId);
    await mkdir(dirname(join(t.path, 'objects', upload.key)), {
      recursive: true,
    });
    await rename(join(dir, 'data'), join(t.path, 'objects', upload.key));
    expect(await t.disk.listParts(upload)).toBeUndefined();
    expect(await t.disk.objectSize(upload.key)).toBe(5);
  });

  test('a slow part has as long as its URL is valid', async () => {
    const slow = await openDisk({ ITEM_UPLOAD_URL_TTL: '1h' });
    expect(slow.api.requestTimeout).toBe(60 * 60_000);
    await slow.close();
    const rpcOnly = await startTestApi({ env: { ITEM_UPLOAD_URL_TTL: '1h' } });
    expect(rpcOnly.requestTimeout).toBeLessThan(60 * 60_000);
    await rpcOnly.close();
  });

  test('a download already under way finishes after the blob is deleted', async () => {
    const body = randomBytes(8 * 1024 ** 2);
    const upload = await start(body.length, body.length);
    await httpTab.put(await t.disk.signPart(upload, 1, soon()), body);
    await t.disk.completeUpload(upload);
    const res = await fetch(await t.disk.signDownload(upload.key, soon()));
    const reader = res.body!.getReader();
    const pieces = [(await reader.read()).value!];
    await t.disk.remove(upload.key);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      pieces.push(value);
    }
    expect(Buffer.compare(Buffer.concat(pieces), body)).toBe(0);
  });

  test('a browser never shows a blob', async () => {
    const upload = await stored(randomBytes(10));
    const res = await fetch(await t.disk.signDownload(upload.key, soon()));
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get('content-disposition')).toBe('attachment');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toContain('no-store');
  });

  test("only the API's own user can read what it stores, and none of it runs", async () => {
    await stored(randomBytes(10));
    // And an upload still going, with a part in.
    const upload = await start(20);
    const url = await t.disk.signPart(upload, 1, soon());
    expect(await httpTab.put(url, randomBytes(20))).toBe(200);
    const modes = { folders: new Set<string>(), files: new Set<string>() };
    for (const entry of await readdir(t.path, {
      recursive: true,
      withFileTypes: true,
    })) {
      const { mode } = await stat(join(entry.parentPath, entry.name));
      modes[entry.isDirectory() ? 'folders' : 'files'].add(
        (mode & 0o777).toString(8),
      );
    }
    expect(modes).toEqual({
      folders: new Set(['700']),
      files: new Set(['600']),
    });
  });

  test('a part without a Content-Length is refused', async () => {
    const upload = await start(5);
    const res = await fetch(await t.disk.signPart(upload, 1, soon()), {
      method: 'PUT',
      body: new Blob([randomBytes(5) as Uint8Array<ArrayBuffer>]).stream(),
      duplex: 'half',
    } as RequestInit);
    expect(res.status).toBe(411);
  });

  test('an upload URL is no download URL, and other methods are refused', async () => {
    const upload = await stored(randomBytes(5));
    const put = await t.disk.signPart(upload, 1, soon());
    expect((await fetch(put)).status).toBe(403);
    const get = await t.disk.signDownload(upload.key, soon());
    expect((await fetch(get, { method: 'DELETE' })).status).toBe(405);
  });

  test("every value in a URL is signed, and another server's key signs nothing", async () => {
    const upload = await start(20);
    const signed = await t.disk.signPart(upload, 1, soon());
    for (const name of ['part', 'offset', 'size', 'expires', 'upload']) {
      const url = new URL(signed);
      const value = url.searchParams.get(name)!;
      url.searchParams.set(
        name,
        name === 'upload' ? newId() : String(Number(value) + 1),
      );
      expect(await httpTab.put(url.href, randomBytes(20))).toBe(403);
    }
    const other = new DiskStorage({
      path: t.path,
      publicUrl: t.api.url,
      secret: randomBytes(32),
    });
    expect(
      await httpTab.put(
        await other.signPart(upload, 1, soon()),
        randomBytes(20),
      ),
    ).toBe(403);
  });

  test('a key never leads out of the folder', async () => {
    for (const key of [
      'clipboards/../../x',
      '../x',
      `clipboards/${newId()}/..`,
      `other/${newId()}/${newId()}`,
    ]) {
      await expect(t.disk.startUpload(key, { size: 1 })).rejects.toThrow();
      await expect(t.disk.remove(key)).rejects.toThrow();
    }
    await expect(t.disk.removePrefix('clipboards/')).rejects.toThrow();
    await expect(t.disk.removePrefix('')).rejects.toThrow();
  });

  test('a closed clipboard leaves no file behind', async () => {
    const { key } = await stored(randomBytes(5));
    await t.disk.removePrefix(key.slice(0, key.lastIndexOf('/') + 1));
    expect(await readdir(join(t.path, 'objects/clipboards'))).toEqual([]);
    expect(await readdir(join(t.path, 'uploads/clipboards'))).toEqual([]);
  });

  test('BLOCKED_IPS applies', async () => {
    const upload = await stored(randomBytes(5));
    const url = await t.disk.signDownload(upload.key, soon());
    const blocked = { [TEST_IP_HEADER]: '203.0.113.7' };
    expect((await fetch(url, { headers: blocked })).status).toBe(403);
    expect((await fetch(url)).status).toBe(200);
  });

  test('CORS allows PUT, GET and Range for CORS_ORIGINS only', async () => {
    const upload = await stored(randomBytes(5));
    const url = await t.disk.signDownload(upload.key, soon());
    const preflight = (origin: string) =>
      fetch(url, {
        method: 'OPTIONS',
        headers: { origin, 'access-control-request-method': 'PUT' },
      });
    const ok = await preflight(APP);
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-origin')).toBe(APP);
    expect(ok.headers.get('access-control-allow-methods')).toBe('GET, PUT');
    expect(
      ok.headers.get('access-control-allow-headers')?.toLowerCase(),
    ).toContain('range');
    const evil = await preflight('https://evil.example');
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();
    const got = await fetch(url, { headers: { origin: APP } });
    expect(got.headers.get('access-control-allow-origin')).toBe(APP);
    expect(
      got.headers.get('access-control-expose-headers')?.toLowerCase(),
    ).toContain('content-range');
  });
});

describe('byte ranges', () => {
  test.each([
    [undefined, undefined],
    ['bytes=0-0', { start: 0, end: 0 }],
    ['bytes=500-', { start: 500, end: 999 }],
    ['bytes=-500', { start: 500, end: 999 }],
    ['bytes=-5000', { start: 0, end: 999 }],
    ['bytes=990-5000', { start: 990, end: 999 }],
    ['bytes=1000-', 'unsatisfiable'],
    ['bytes=-0', 'unsatisfiable'],
    // Not understood, or several ranges: the whole blob, as RFC 9110 allows.
    ['bytes=5-2', undefined],
    ['bytes=0-1,5-6', undefined],
    ['bytes=-', undefined],
    ['items=0-1', undefined],
  ])('%s of 1000 bytes', (header, expected) => {
    expect(rangeOf(header, 1000)).toEqual(expected);
  });
});
