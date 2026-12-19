import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { concatBytes } from '@clipboard/crypto';
import { describe, expect, test } from 'vitest';
import {
  GiB,
  HOUR,
  ITEM_MAX_PARTS,
  ITEM_MAX_SIZE,
  PART_SIZE_ACCEPTED_MAX,
  UPLOAD_URLS_PER_CALL_MAX,
} from '@clipboard/config';
import { createPartUrls, partsFit, uploadParts } from './upload';

/*
 * uploadParts cuts a stream into parts and puts each one, a few at a time,
 * sending a failed part again with the very bytes it sent first.
 */

/** A stream of `bytes` in pieces of `piece` bytes, counting how often it's read. */
function source(bytes: Uint8Array, piece: number) {
  const reads = { count: 0, cancelled: false };
  let offset = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      reads.count++;
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.slice(offset, offset + piece));
      offset += piece;
    },
    cancel() {
      reads.cancelled = true;
    },
  });
  return { stream, reads };
}

function bytesOf(n: number): Uint8Array {
  return Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) & 0xff);
}

const opts = (onProgress: (sent: number) => void = () => {}) => ({
  concurrency: 4,
  retries: 3,
  onProgress,
});

describe('uploadParts', () => {
  test('cuts the stream into numbered parts of partSize, the last one ragged', async () => {
    const bytes = bytesOf(1000);
    const parts = new Map<number, Uint8Array>();
    const progress: number[] = [];
    await uploadParts(
      source(bytes, 77).stream,
      256,
      async (part, body) => void parts.set(part, new Uint8Array(body)),
      opts((sent) => progress.push(sent)),
    );
    expect([...parts.keys()].sort()).toEqual([1, 2, 3, 4]);
    expect([1, 2, 3, 4].map((p) => parts.get(p)!.length)).toEqual([
      256, 256, 256, 232,
    ]);
    expect(concatBytes(...[1, 2, 3, 4].map((p) => parts.get(p)!))).toEqual(
      bytes,
    );
    expect(progress.at(-1)).toBe(1000);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
  });

  test('with `only`, puts just those parts, the same bytes, and stops reading after the last', async () => {
    const bytes = bytesOf(1000);
    const { stream, reads } = source(bytes, 77);
    const parts = new Map<number, Uint8Array>();
    const read = await uploadParts(
      stream,
      256,
      async (part, body) => void parts.set(part, new Uint8Array(body)),
      { ...opts(), only: new Set([2]) },
    );
    expect(read).toBe(2);
    expect([...parts.keys()]).toEqual([2]);
    expect(parts.get(2)).toEqual(bytes.slice(256, 512));
    expect(reads.cancelled).toBe(true);
  });

  test('an exact multiple of partSize has no empty last part', async () => {
    const seen: number[] = [];
    await uploadParts(
      source(bytesOf(512), 100).stream,
      256,
      async (_part, body) => void seen.push(body.length),
      opts(),
    );
    expect(seen).toEqual([256, 256]);
  });

  test('keeps at most `concurrency` parts in flight, and reads no further meanwhile', async () => {
    let inFlight = 0;
    let most = 0;
    const releases: (() => void)[] = [];
    const src = source(bytesOf(10 * 64), 64);
    const done = uploadParts(
      src.stream,
      64,
      async () => {
        inFlight++;
        most = Math.max(most, inFlight);
        await new Promise<void>((resolve) => releases.push(resolve));
        inFlight--;
      },
      { concurrency: 3, retries: 0, onProgress: () => {} },
    );
    let settled = false;
    void done.finally(() => (settled = true));
    await expect.poll(() => releases.length).toBe(3);
    // Three parts held, and the source not read past them (plus one look ahead).
    expect(src.reads.count).toBeLessThanOrEqual(5);
    for (;;) {
      await expect.poll(() => settled || releases.length > 0).toBe(true);
      if (settled) {
        break;
      }
      releases.shift()?.();
    }
    await done;
    expect(most).toBe(3);
  });

  test('a part that fails twice is sent again with the same bytes, and the source is read once', async () => {
    const bytes = bytesOf(600);
    const attempts = new Map<number, Uint8Array[]>();
    const src = source(bytes, 50);
    await uploadParts(
      src.stream,
      256,
      async (part, body) => {
        const list = attempts.get(part) ?? [];
        list.push(new Uint8Array(body));
        attempts.set(part, list);
        if (part === 3 && list.length <= 2) {
          throw new Error('dropped');
        }
      },
      opts(),
    );
    const third = attempts.get(3)!;
    expect(third).toHaveLength(3);
    expect(third[1]).toEqual(third[0]);
    expect(third[2]).toEqual(third[0]);
    expect(third[0]).toEqual(bytes.slice(512));
    expect(attempts.get(1)).toHaveLength(1);
    // One pass over the source: 600 / 50 pieces and the end.
    expect(src.reads.count).toBe(13);
  });

  test('gives up after `retries` more attempts: rejects and stops reading', async () => {
    const src = source(bytesOf(4096), 64);
    let calls = 0;
    const err = await uploadParts(
      src.stream,
      256,
      async (part) => {
        calls++;
        if (part === 1) {
          throw new Error('storage refused');
        }
      },
      { concurrency: 1, retries: 3, onProgress: () => {} },
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('storage refused');
    // Part 1, four times, and nothing after it.
    expect(calls).toBe(4);
    expect(src.reads.cancelled).toBe(true);
  });

  test("a part's buffer is made at its own size, only once it may go", async () => {
    // A buffer of partSize bytes made up front could never be allocated.
    const seen: number[] = [];
    await uploadParts(
      source(bytesOf(1000), 64).stream,
      Number.MAX_SAFE_INTEGER,
      async (_part, body) => void seen.push(body.buffer.byteLength),
      opts(),
    );
    expect(seen).toEqual([1000]);
  });

  test('a source that fails rejects the upload', async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error('read failed'));
      },
    });
    await expect(
      uploadParts(stream, 256, async () => {}, opts()),
    ).rejects.toThrow('read failed');
  });
});

describe('partsFit', () => {
  const MiB = 1024 * 1024;

  test('takes the parts docs/items.md gives: part_size each but the last, covering the size', () => {
    expect(partsFit(614_561, 262_144n, 3)).toBe(true);
    expect(partsFit(524_288, 262_144n, 2)).toBe(true);
    expect(partsFit(100, 16n * BigInt(MiB), 1)).toBe(true);
  });

  test('a 10 GB item is accepted in 16 MiB parts', () => {
    expect(ITEM_MAX_SIZE).toBe(10 * GiB);
    expect(partsFit(ITEM_MAX_SIZE, 16n * BigInt(MiB), 640)).toBe(true);
    expect(partsFit(ITEM_MAX_SIZE - 1, 16n * BigInt(MiB), 640)).toBe(true);
  });

  test('parts of 17 MiB are refused, however large the item', () => {
    const part = 17n * BigInt(MiB);
    expect(partsFit(34 * MiB, part, 2)).toBe(false);
    const count = Math.ceil(ITEM_MAX_SIZE / (17 * MiB));
    expect(partsFit(ITEM_MAX_SIZE, part, count)).toBe(false);
    // Parts don't grow with very large items any more (no size / 10000).
    const huge = 200 * GiB;
    expect(partsFit(huge, BigInt(Math.ceil(huge / 10_000)), 10_000)).toBe(
      false,
    );
  });

  test('refuses more than ITEM_MAX_PARTS parts, however small each is', () => {
    // 100 MiB in parts of 1 byte: they fit the size, but would be ~100
    // million PUTs and as many URLs held.
    expect(partsFit(100 * MiB, 1n, 104_857_600)).toBe(false);
    // One part over the bound, then exactly at it.
    const size = ITEM_MAX_PARTS * 1000 + 1;
    expect(partsFit(size, 1000n, ITEM_MAX_PARTS + 1)).toBe(false);
    expect(partsFit(ITEM_MAX_PARTS * 1000, 1000n, ITEM_MAX_PARTS)).toBe(true);
    // The largest item in the smallest parts S3 accepts is at the bound.
    const min = 5n * BigInt(MiB);
    expect(partsFit(ITEM_MAX_SIZE, min, ITEM_MAX_PARTS)).toBe(true);
  });

  test('caps the largest part this tab holds: the item itself when there is one part', () => {
    // One part, whatever part_size says: an ITEM_PART_SIZE above the cap
    // still sends a small item, in one buffer of its own size.
    expect(partsFit(100, 128n * BigInt(MiB), 1)).toBe(true);
    expect(partsFit(100, 1n << 40n, 1)).toBe(true);
    // Several parts at the cap, under it in all.
    const max = BigInt(PART_SIZE_ACCEPTED_MAX);
    expect(partsFit(2 * PART_SIZE_ACCEPTED_MAX + 5, max, 3)).toBe(true);
    // Several parts over the cap: each would be a 128 MiB buffer.
    expect(partsFit(200 * MiB, 128n * BigInt(MiB), 2)).toBe(false);
    expect(partsFit(2 * PART_SIZE_ACCEPTED_MAX + 2, max + 1n, 2)).toBe(false);
    // One part larger than the cap is refused too: it's held whole.
    expect(partsFit(100 * MiB, 100n * BigInt(MiB), 1)).toBe(false);
  });

  test('refuses parts that miss the size or overshoot it', () => {
    // Too few to cover it.
    expect(partsFit(614_561, 262_144n, 2)).toBe(false);
    expect(partsFit(614_561, 1n, 3)).toBe(false);
    // A whole part more than needed.
    expect(partsFit(524_288, 262_144n, 3)).toBe(false);
    // No parts, or parts of no size.
    expect(partsFit(100, 100n, 0)).toBe(false);
    expect(partsFit(100, 0n, 1)).toBe(false);
  });
});

describe('createPartUrls', () => {
  test('signs with the stream ID it is given, and asks nothing of the stream itself', async () => {
    const asked: { streamId: string; firstPart: number }[] = [];
    const client = {
      getUploadUrls: async (req: { streamId: string; firstPart: number }) => {
        asked.push({ streamId: req.streamId, firstPart: req.firstPart });
        return {
          uploadUrls: [
            {
              part: req.firstPart,
              url: `https://s.invalid/${req.firstPart}`,
              expiresAt: timestampFromMs(HOUR),
            },
          ],
        };
      },
    };
    const urls = createPartUrls({
      client: client as unknown as Parameters<
        typeof createPartUrls
      >[0]['client'],
      clock: { now: () => 0, setTimeout: () => 0, clearTimeout: () => {} },
      itemId: 'item-1',
      partCount: 3,
      first: [],
    });
    expect(await urls.get(2, 'stream-7')).toBe('https://s.invalid/2');
    expect(asked).toEqual([{ streamId: 'stream-7', firstPart: 2 }]);
  });

  test('asks for at most UPLOAD_URLS_PER_CALL_MAX URLs a call, and none past the last part', async () => {
    const partCount = 2 * UPLOAD_URLS_PER_CALL_MAX + 50;
    const asked: { firstPart: number; count: number }[] = [];
    const client = {
      getUploadUrls: async (req: { firstPart: number; count: number }) => {
        asked.push({ firstPart: req.firstPart, count: req.count });
        return {
          uploadUrls: Array.from({ length: req.count }, (_, i) => ({
            part: req.firstPart + i,
            url: `https://s.invalid/${req.firstPart + i}`,
            expiresAt: timestampFromMs(HOUR),
          })),
        };
      },
    };
    const urls = createPartUrls({
      client: client as unknown as Parameters<
        typeof createPartUrls
      >[0]['client'],
      clock: { now: () => 0, setTimeout: () => 0, clearTimeout: () => {} },
      itemId: 'item-1',
      partCount,
      first: [],
    });
    for (let part = 1; part <= partCount; part++) {
      expect(await urls.get(part, 'stream-7')).toBe(
        `https://s.invalid/${part}`,
      );
    }
    expect(asked).toEqual([
      { firstPart: 1, count: UPLOAD_URLS_PER_CALL_MAX },
      {
        firstPart: UPLOAD_URLS_PER_CALL_MAX + 1,
        count: UPLOAD_URLS_PER_CALL_MAX,
      },
      { firstPart: 2 * UPLOAD_URLS_PER_CALL_MAX + 1, count: 50 },
    ]);
  });
});
