import type { Client } from '@connectrpc/connect';
import type { PublicItemService, UploadUrl } from '@clipboard/proto-gen';
import { timestampMs } from '@bufbuild/protobuf/wkt';
import type { Clock } from '../clock.js';
import type { StreamReady } from '../ready.js';

/*
 * Putting an encrypted stream into storage in parts (docs/items.md, "Adding an
 * item"). A part is a slice of ciphertext, never encrypted again. The tab
 * keeps each part's bytes until storage has them, so a part that fails is
 * sent again with those very bytes: the stream is read once, and nothing is
 * encrypted twice.
 */

type ItemClient = Client<typeof PublicItemService>;

/** Part uploads at once, and how often a failed one is sent again. */
export const PART_CONCURRENCY = 4;
export const PART_RETRIES = 3;

/** Progress goes to the API at most this often (docs/items.md). */
export const PROGRESS_INTERVAL_MS = 1000;

/** An upload URL this close to its expiry is signed again first. */
const URL_MARGIN_MS = 30_000;

/** Upload URLs one GetUploadUrls returns at most. */
const URLS_PER_CALL = 100;

/**
 * Reads `source` once, cuts it into parts of `partSize` bytes (the last one
 * may be shorter), and puts each with `putPart`, numbered from 1, with at
 * most `concurrency` parts in flight and no reading ahead while they are. A
 * part that fails goes again, with the same bytes, up to `retries` more
 * times; past that the upload stops reading and rejects once the parts in
 * flight settle. `onProgress` gets the bytes storage has confirmed so far.
 */
export async function uploadParts(
  source: ReadableStream<Uint8Array>,
  partSize: number,
  putPart: (part: number, body: Uint8Array<ArrayBuffer>) => Promise<void>,
  opts: {
    concurrency: number;
    retries: number;
    onProgress(sent: number): void;
  },
): Promise<void> {
  if (!Number.isSafeInteger(partSize) || partSize <= 0) {
    throw new RangeError('Invalid part size');
  }
  const reader = source.getReader();
  const inFlight = new Set<Promise<void>>();
  let failure: { err: unknown } | undefined;
  let sent = 0;
  let parts = 0;

  async function send(part: number, body: Uint8Array<ArrayBuffer>) {
    for (let attempt = 0; ; attempt++) {
      try {
        await putPart(part, body);
        break;
      } catch (err) {
        // Another part gave up: no point in going on.
        if (attempt >= opts.retries || failure) throw err;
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

  let buffer = new Uint8Array(partSize);
  let filled = 0;
  try {
    reading: for (;;) {
      await room();
      if (failure) break;
      const { done, value } = await reader.read();
      if (done) break;
      let offset = 0;
      while (offset < value.length) {
        const n = Math.min(partSize - filled, value.length - offset);
        buffer.set(value.subarray(offset, offset + n), filled);
        filled += n;
        offset += n;
        if (filled < partSize) continue;
        start(buffer);
        buffer = new Uint8Array(partSize);
        filled = 0;
        await room();
        if (failure) break reading;
      }
    }
    if (!failure && filled > 0) start(buffer.slice(0, filled));
  } catch (err) {
    failure ??= { err };
  }
  while (inFlight.size > 0) await Promise.race(inFlight);
  if (failure) {
    await reader.cancel().catch(() => undefined);
    throw failure.err;
  }
  reader.releaseLock();
}

export interface PartUrls {
  /** A valid URL for `part`, signing more when it has none. */
  get(part: number): Promise<string>;
  /** Storage refused `part`'s URL: the next `get` signs a new one. */
  drop(part: number): void;
}

/**
 * The upload URLs of one item: those CreateItem returned, then more from
 * GetUploadUrls, up to 100 at a time, for parts not signed yet or whose URL
 * is about to expire.
 */
export function createPartUrls(o: {
  client: ItemClient;
  ready: StreamReady;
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
    return u && u.expiresAtMs - o.clock.now() > URL_MARGIN_MS
      ? u.url
      : undefined;
  };

  async function sign(part: number) {
    const res = await o.client.getUploadUrls({
      itemId: o.itemId,
      streamId: await o.ready.streamId(),
      firstPart: part,
      count: Math.min(URLS_PER_CALL, o.partCount - part + 1),
    });
    keep(res.uploadUrls);
  }

  return {
    async get(part) {
      for (;;) {
        const url = valid(part);
        if (url !== undefined) return url;
        if (signing) {
          await signing.catch(() => undefined);
          continue;
        }
        signing = sign(part).finally(() => (signing = undefined));
        await signing;
        const signed = valid(part);
        if (signed === undefined)
          throw new Error('No upload URL for this part.');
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
 * Reports upload progress at most once per PROGRESS_INTERVAL_MS of the
 * injected clock: at once when the last report is old enough, otherwise the
 * latest figure once the interval has passed.
 */
export function createProgressPacer(
  clock: Clock,
  report: (sent: number) => Promise<unknown>,
): ProgressPacer {
  let lastAt = Number.NEGATIVE_INFINITY;
  let latest = 0;
  let reported = 0;
  let timer: number | undefined;
  let stopped = false;

  function fire() {
    timer = undefined;
    if (stopped || latest === reported) return;
    lastAt = clock.now();
    reported = latest;
    // Only for the progress bar: a lost report changes nothing.
    report(latest).catch(() => undefined);
  }

  return {
    update(sent) {
      latest = sent;
      if (stopped || timer !== undefined) return;
      const wait = lastAt + PROGRESS_INTERVAL_MS - clock.now();
      if (wait <= 0) fire();
      else timer = clock.setTimeout(fire, wait);
    },
    stop() {
      stopped = true;
      if (timer !== undefined) clock.clearTimeout(timer);
      timer = undefined;
    },
  };
}
