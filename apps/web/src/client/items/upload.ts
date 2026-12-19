import type { Client } from '@connectrpc/connect';
import {
  ITEM_MAX_PARTS,
  PART_SIZE_ACCEPTED_MAX,
  PROGRESS_INTERVAL,
  UPLOAD_URL_MARGIN,
  UPLOAD_URLS_PER_CALL_MAX,
} from '@clipboard/config';
import type { PublicItemService, UploadUrl } from '@clipboard/proto-gen';
import { timestampMs } from '@bufbuild/protobuf/wkt';
import type { Clock } from '../clock';

/*
 * Putting an encrypted stream into storage in parts (docs/items.md, "Adding an
 * item"). A part is a slice of ciphertext, never encrypted again. The tab
 * keeps each part's bytes until storage has them, so a part that fails is
 * sent again with those very bytes: the stream is read once, and nothing is
 * encrypted twice. (Parts storage lost after it confirmed them come from a
 * second stream, transfer.ts, each checked before it goes.)
 */

type ItemClient = Client<typeof PublicItemService>;

/**
 * Whether CreateItem's parts fit the size this tab declared (docs/items.md):
 * every part `partSize` bytes but the last, so `partCount` of them cover
 * `size` exactly, no more than ITEM_MAX_PARTS of them, and the largest part
 * this tab will hold no larger than PART_SIZE_ACCEPTED_MAX (16 MiB: four
 * parts in flight hold about 64 MB). The server's answer is checked, never
 * trusted: it decides how much memory each part takes, and how many URLs this
 * tab asks for, keeps and PUTs to. The largest part is the item itself when
 * there is one part (a part is cut at its own size, uploadParts), so one part
 * passes with any `partSize` that covers the size.
 */
export function partsFit(
  size: number,
  partSize: bigint,
  partCount: number,
): boolean {
  if (!Number.isSafeInteger(size) || size <= 0) {
    return false;
  }
  if (!Number.isInteger(partCount) || partCount < 1) {
    return false;
  }
  if (partCount > ITEM_MAX_PARTS) {
    return false;
  }
  if (partSize < 1n) {
    return false;
  }
  const total = BigInt(size);
  const largest = partCount === 1 ? total : partSize;
  if (largest > BigInt(PART_SIZE_ACCEPTED_MAX)) {
    return false;
  }
  const count = BigInt(partCount);
  return count * partSize >= total && (count - 1n) * partSize < total;
}

/**
 * Reads `source` once, cuts it into parts of `partSize` bytes (the last one
 * may be shorter), and puts each with `putPart`, numbered from 1, with at
 * most `concurrency` parts in flight and no reading ahead while they are. A
 * part's buffer is made only once it may go, at its own size, so at most
 * `concurrency` exist. With `only`, the other parts are read past, never
 * put, and reading stops after the last of `only`. `prepare` sees each part
 * once before its first PUT; its rejection stops the upload with no retry. A
 * part that fails (an error answer: `putPart` rides out dropped connections
 * itself, drops.ts) goes again, with the same bytes, up to `retries` more
 * times; past that the upload stops reading and rejects once the parts in
 * flight settle. `onProgress` gets the bytes storage has confirmed so far.
 * Resolves with how many parts it read.
 */
export async function uploadParts(
  source: ReadableStream<Uint8Array>,
  partSize: number,
  putPart: (part: number, body: Uint8Array<ArrayBuffer>) => Promise<void>,
  opts: {
    concurrency: number;
    retries: number;
    only?: ReadonlySet<number>;
    prepare?(part: number, body: Uint8Array<ArrayBuffer>): Promise<void>;
    onProgress(sent: number): void;
  },
): Promise<number> {
  if (!Number.isSafeInteger(partSize) || partSize <= 0) {
    throw new RangeError('Invalid part size');
  }
  const reader = source.getReader();
  const inFlight = new Set<Promise<void>>();
  const { only } = opts;
  const lastWanted = only ? Math.max(0, ...only) : Number.POSITIVE_INFINITY;
  let failure: { err: unknown } | undefined;
  let sent = 0;
  let parts = 0;

  async function send(part: number, body: Uint8Array<ArrayBuffer>) {
    await opts.prepare?.(part, body);
    for (let attempt = 0; ; attempt++) {
      try {
        await putPart(part, body);
        break;
      } catch (err) {
        // Another part gave up: no point in going on.
        if (attempt >= opts.retries || failure) {
          throw err;
        }
      }
    }
    sent += body.length;
    opts.onProgress(sent);
  }

  /** Starts a part. Its bytes are its own: nothing else holds or changes them. */
  function start(body: Uint8Array<ArrayBuffer>) {
    const p: Promise<void> = send(++parts, body)
      .catch((err: unknown) => {
        failure ??= { err };
      })
      .finally(() => inFlight.delete(p));
    inFlight.add(p);
  }

  async function room() {
    while (inFlight.size >= opts.concurrency && !failure) {
      await Promise.race(inFlight);
    }
  }

  /** What was read toward the next part, copied out once it's whole. */
  let pieces: Uint8Array[] = [];
  let filled = 0;

  /** The next part, in a buffer of exactly its size, made only now. */
  function cut(): Uint8Array<ArrayBuffer> {
    const body = new Uint8Array(filled);
    let at = 0;
    for (const piece of pieces) {
      body.set(piece, at);
      at += piece.length;
    }
    pieces = [];
    filled = 0;
    return body;
  }

  /** The part read so far: started, or read past when `only` leaves it out. */
  function next() {
    if (only === undefined || only.has(parts + 1)) {
      return start(cut());
    }
    parts++;
    pieces = [];
    filled = 0;
  }

  /** Read up to the last part wanted: the rest needn't be read. */
  let enough = false;
  try {
    reading: for (;;) {
      // Reading toward a part starts only once it may go.
      await room();
      if (failure) {
        break;
      }
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      let offset = 0;
      while (offset < value.length) {
        const n = Math.min(partSize - filled, value.length - offset);
        pieces.push(value.subarray(offset, offset + n));
        filled += n;
        offset += n;
        if (filled < partSize) {
          continue;
        }
        next();
        enough = parts >= lastWanted;
        if (enough) {
          break reading;
        }
        await room();
        if (failure) {
          break reading;
        }
      }
    }
    if (!failure && !enough && filled > 0) {
      next();
    }
  } catch (err) {
    failure ??= { err };
  }
  while (inFlight.size > 0) {
    await Promise.race(inFlight);
  }
  if (failure || enough) {
    await reader.cancel().catch(() => undefined);
  } else {
    reader.releaseLock();
  }
  if (failure) {
    throw failure.err;
  }
  return parts;
}

export interface PartUrls {
  /**
   * A valid URL for `part`, signing more when it has none, with GetUploadUrls
   * naming `streamId` (the caller's, which waited for the stream already).
   */
  get(part: number, streamId: string): Promise<string>;
  /** Storage refused `part`'s URL: the next `get` signs a new one. */
  drop(part: number): void;
}

/**
 * The upload URLs of one item: those CreateItem returned, then more from
 * GetUploadUrls, up to UPLOAD_URLS_PER_CALL_MAX at a time, for parts not
 * signed yet or whose URL is about to expire.
 */
export function createPartUrls(o: {
  client: ItemClient;
  clock: Clock;
  itemId: string;
  partCount: number;
  first: readonly UploadUrl[];
}): PartUrls {
  const urls = new Map<number, { url: string; expiresAtMs: number }>();
  let signing: Promise<void> | undefined;

  function keep(list: readonly UploadUrl[]) {
    for (const u of list) {
      const expiresAtMs = u.expiresAt ? timestampMs(u.expiresAt) : 0;
      urls.set(u.part, { url: u.url, expiresAtMs });
    }
  }
  keep(o.first);

  const valid = (part: number) => {
    const u = urls.get(part);
    return u && u.expiresAtMs - o.clock.now() > UPLOAD_URL_MARGIN
      ? u.url
      : undefined;
  };

  async function sign(part: number, streamId: string) {
    const res = await o.client.getUploadUrls({
      itemId: o.itemId,
      streamId,
      firstPart: part,
      count: Math.min(UPLOAD_URLS_PER_CALL_MAX, o.partCount - part + 1),
    });
    keep(res.uploadUrls);
  }

  return {
    async get(part, streamId) {
      for (;;) {
        const url = valid(part);
        if (url !== undefined) {
          return url;
        }
        if (signing) {
          await signing.catch(() => undefined);
          continue;
        }
        signing = sign(part, streamId).finally(() => (signing = undefined));
        await signing;
        const signed = valid(part);
        if (signed === undefined) {
          throw new Error('No upload URL for this part.');
        }
        return signed;
      }
    },
    drop: (part) => void urls.delete(part),
  };
}

export interface ProgressPacer {
  /** The bytes storage holds now; reported at most once a clock second. */
  update(sent: number): void;
  /** No more reports: the upload ended. */
  stop(): void;
}

/**
 * Reports upload progress at most once per PROGRESS_INTERVAL of the
 * injected clock: at once when the last report is old enough, otherwise the
 * latest figure once the interval has passed. One report at a time, so a
 * report that rides out a dropped connection never lands after a later one;
 * `stop` aborts the one under way through `report`'s signal.
 */
export function createProgressPacer(
  clock: Clock,
  report: (sent: number, signal: AbortSignal) => Promise<unknown>,
): ProgressPacer {
  let lastAt = Number.NEGATIVE_INFINITY;
  let latest = 0;
  let reported = 0;
  let timer: number | undefined;
  let stopped = false;
  let reporting = false;
  const ended = new AbortController();

  function schedule() {
    if (stopped || reporting || timer !== undefined) {
      return;
    }
    if (latest === reported) {
      return;
    }
    const wait = lastAt + PROGRESS_INTERVAL - clock.now();
    if (wait <= 0) {
      fire();
    } else {
      timer = clock.setTimeout(fire, wait);
    }
  }

  function fire() {
    timer = undefined;
    if (stopped || latest === reported) {
      return;
    }
    lastAt = clock.now();
    reported = latest;
    reporting = true;
    // Only for the progress bar: a lost report changes nothing.
    void report(latest, ended.signal)
      .catch(() => undefined)
      .finally(() => {
        reporting = false;
        schedule();
      });
  }

  return {
    update(sent) {
      latest = sent;
      schedule();
    },
    stop() {
      stopped = true;
      if (timer !== undefined) {
        clock.clearTimeout(timer);
      }
      timer = undefined;
      ended.abort(new Error('The upload ended.'));
    },
  };
}
