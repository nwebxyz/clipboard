import { KiB } from '@clipboard/config';
import { randomBytes, toBase32Lower } from '@clipboard/crypto';
import type { Clock } from '../client/clock';

/*
 * The mock's object storage (docs/items.md, "Storage"), reached only through
 * `fetch`: the engine's injected one, which the mock entry and the test world
 * point here. It answers two kinds of signed URL, both on the host
 * `mock.storage.invalid`, which is never resolved: nothing goes to the
 * network.
 *
 * - `PUT https://mock.storage.invalid/<item>/<part>?sig=<random>` stores one
 *   part. Its size is signed into the URL, so a bigger part is refused, and a
 *   URL past its expiry or with another signature is refused too.
 * - `GET https://mock.storage.invalid/<item>?sig=<random>` reads the joined
 *   blob, whole or as one byte range.
 *
 * Every transfer waits a short delay per 256 KiB on the mock's clock, so
 * progress bars move. It holds ciphertext only.
 */

export const STORAGE_HOST = 'mock.storage.invalid';

/** Bytes per delay step, and per piece of a download: the mock's own pace. */
const STEP_BYTES = 256 * KiB;

interface Grant {
  method: 'PUT' | 'GET';
  itemId: string;
  /** PUT only: the part, and the most bytes it may have. */
  part?: number;
  maxSize?: number;
  expiresAtMs: number;
}

export interface MockStorageOptions {
  clock: Clock;
  /** The delay per 256 KiB transferred. */
  delayMs: number;
  /** Counts each request, as `storage.put` or `storage.get`. */
  count(name: string): void;
}

export interface MockStorage {
  fetch: typeof fetch;
  /** A URL to PUT part `part` of at most `size` bytes. */
  signPart(
    itemId: string,
    part: number,
    size: number,
    expiresAtMs: number,
  ): string;
  /** A URL to GET the joined blob, with byte ranges allowed. */
  signDownload(itemId: string, expiresAtMs: number): string;
  /** The parts stored for an upload: part number → size. */
  storedParts(itemId: string): ReadonlyMap<number, number>;
  /** Joins parts 1 to `count` into the blob; the parts go. */
  join(itemId: string, count: number): void;
  /** Aborts an upload or deletes a blob. */
  remove(itemId: string): void;
  /** The next `n` part uploads fail (only those of `part`, when given). */
  failNextPartUploads(n: number, part?: number): void;
}

function respond(status: number, body?: BodyInit, headers?: HeadersInit) {
  return new Response(body ?? null, { status, headers });
}

/** Waits `ms` on the mock's clock; an abort ends the wait with its reason. */
function sleep(clock: Clock, ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      return reject(signal.reason);
    }
    const timer = clock.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clock.clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** `bytes=a-b` or `bytes=a-` of a blob of `size` bytes, or undefined. */
function rangeOf(header: string | null, size: number) {
  const m = header === null ? null : /^bytes=(\d+)-(\d*)$/.exec(header);
  if (m === null) {
    return undefined;
  }
  const start = Number(m[1]);
  const end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  return start <= end ? { start, end } : undefined;
}

export function createMockStorage(o: MockStorageOptions): MockStorage {
  const { clock, delayMs } = o;
  const grants = new Map<string, Grant>();
  const uploads = new Map<string, Map<number, Uint8Array>>();
  const blobs = new Map<string, Uint8Array>();
  const failures: { part: number | undefined }[] = [];

  function sign(grant: Grant): string {
    // Expired URLs are of no use to anyone: they go as new ones are made.
    for (const [sig, g] of grants) {
      if (clock.now() > g.expiresAtMs) {
        grants.delete(sig);
      }
    }
    const sig = toBase32Lower(randomBytes(16));
    grants.set(sig, grant);
    return sig;
  }

  /** Takes one planned failure for `part`, if there is one. */
  function failsNow(part: number): boolean {
    const i = failures.findIndex(
      (f) => f.part === undefined || f.part === part,
    );
    if (i < 0) {
      return false;
    }
    failures.splice(i, 1);
    return true;
  }

  async function put(req: Request, grant: Grant): Promise<Response> {
    const body = new Uint8Array(await req.arrayBuffer());
    const part = grant.part ?? 0;
    if (body.length > (grant.maxSize ?? 0)) {
      return respond(400);
    }
    await sleep(
      clock,
      delayMs * Math.max(1, Math.ceil(body.length / STEP_BYTES)),
      req.signal,
    );
    if (failsNow(part)) {
      return respond(503);
    }
    const parts = uploads.get(grant.itemId);
    // Aborted or completed meanwhile.
    if (parts === undefined) {
      return respond(404);
    }
    parts.set(part, body);
    return respond(200, undefined, { etag: `"${grant.itemId}-${part}"` });
  }

  function get(req: Request, grant: Grant): Response {
    // A download already under way may finish: it keeps these bytes.
    const blob = blobs.get(grant.itemId);
    if (blob === undefined) {
      return respond(404);
    }
    const range = rangeOf(req.headers.get('range'), blob.length);
    const bytes = range ? blob.subarray(range.start, range.end + 1) : blob;
    let offset = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (offset >= bytes.length) {
          return controller.close();
        }
        await sleep(clock, delayMs, req.signal);
        controller.enqueue(bytes.slice(offset, offset + STEP_BYTES));
        offset += STEP_BYTES;
      },
    });
    if (range === undefined) {
      return respond(200, body);
    }
    return respond(206, body, {
      'content-range': `bytes ${range.start}-${range.end}/${blob.length}`,
    });
  }

  async function storageFetch(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.hostname !== STORAGE_HOST) {
      throw new TypeError('The mock storage answers its own URLs only.');
    }
    const method = req.method === 'PUT' ? 'PUT' : 'GET';
    o.count(method === 'PUT' ? 'storage.put' : 'storage.get');
    const grant = grants.get(url.searchParams.get('sig') ?? '');
    const path =
      grant?.part === undefined
        ? `/${grant?.itemId}`
        : `/${grant.itemId}/${grant.part}`;
    if (
      grant === undefined ||
      grant.method !== method ||
      url.pathname !== path ||
      clock.now() > grant.expiresAtMs
    ) {
      return respond(403);
    }
    return method === 'PUT' ? put(req, grant) : get(req, grant);
  }

  return {
    fetch: storageFetch,

    signPart(itemId, part, size, expiresAtMs) {
      if (!uploads.has(itemId) && !blobs.has(itemId)) {
        uploads.set(itemId, new Map());
      }
      const sig = sign({
        method: 'PUT',
        itemId,
        part,
        maxSize: size,
        expiresAtMs,
      });
      return `https://${STORAGE_HOST}/${itemId}/${part}?sig=${sig}`;
    },

    signDownload(itemId, expiresAtMs) {
      const sig = sign({ method: 'GET', itemId, expiresAtMs });
      return `https://${STORAGE_HOST}/${itemId}?sig=${sig}`;
    },

    storedParts(itemId) {
      const parts = uploads.get(itemId) ?? new Map<number, Uint8Array>();
      return new Map([...parts].map(([part, body]) => [part, body.length]));
    },

    join(itemId, count) {
      const parts = uploads.get(itemId);
      if (parts === undefined) {
        return;
      }
      const pieces = Array.from(
        { length: count },
        (_, i) => parts.get(i + 1) ?? new Uint8Array(0),
      );
      const blob = new Uint8Array(pieces.reduce((n, p) => n + p.length, 0));
      let offset = 0;
      for (const p of pieces) {
        blob.set(p, offset);
        offset += p.length;
      }
      uploads.delete(itemId);
      blobs.set(itemId, blob);
    },

    remove(itemId) {
      // Its URLs answer 404 from now on, until they expire.
      uploads.delete(itemId);
      blobs.delete(itemId);
    },

    failNextPartUploads(n, part) {
      for (let i = 0; i < n; i++) {
        failures.push({ part });
      }
    },
  };
}
