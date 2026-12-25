import { create } from '@bufbuild/protobuf';
import {
  CHUNK_SIZE,
  encryptBytes,
  generateContentKey,
} from '@clipboard/crypto';
import {
  Item_Kind,
  Item_State,
  ItemHeaderSchema,
  ItemSchema,
} from '@clipboard/proto-gen';
import { RECONNECT_BACKOFF } from '@clipboard/config';
import { describe, expect, test, vi } from 'vitest';
import { createTestClock } from '../testing/clock';
import { type DownloadDeps, downloadItem, revealSecret } from './download';
import { newKnown, retire, wipe } from './memory';
import { createItemSeal } from './seal';

/*
 * A download that fails to decrypt late has already handed out authentic
 * early chunks: all of it goes. An item that ends while its download runs
 * keeps its key until the download ends; one wiped (the tab left) stops the
 * download. A seal is used once.
 */

/** Two whole chunks and a bit, so the first ones check out before the last fails. */
const PLAIN = new Uint8Array(2 * CHUNK_SIZE + 100).map((_, i) => i & 0xff);

async function scene(
  tamper: boolean,
  kind = Item_Kind.FILE,
  /** Holds the body's last piece back until it's called. */
  hold?: (release: () => void) => void,
) {
  const contentKey = generateContentKey();
  const body = await encryptBytes(contentKey, PLAIN);
  // The last byte is in the last chunk's tag.
  if (tamper) {
    body[body.length - 1]! ^= 1;
  }
  const k = newKnown(
    'item-1',
    'clip-1',
    false,
    create(ItemSchema, {
      id: 'item-1',
      clipboardId: 'clip-1',
      kind,
      size: BigInt(body.length),
      state: Item_State.READY,
    }),
  );
  k.contentKey = contentKey;
  k.header = create(ItemHeaderSchema, { mimeType: 'application/pdf' });
  const calls = { urls: 0 };
  /** What the uploader would be told. */
  const told: string[] = [];
  const deps = {
    client: {
      getDownloadUrl: async () => {
        calls.urls++;
        return { url: 'https://storage.invalid/item-1' };
      },
    },
    ready: {
      streamId: async () => 'stream-1',
      gone: () => false,
      isOpen: () => true,
    },
    clock: createTestClock(),
    // A body in pieces, as storage streams it.
    fetch: async (_url: string, init?: RequestInit) =>
      new Response(
        new ReadableStream({
          start(controller) {
            const last = body.length - 50_000;
            for (let i = 0; i < last; i += 50_000) {
              controller.enqueue(body.slice(i, Math.min(last, i + 50_000)));
            }
            const end = () => {
              controller.enqueue(body.slice(Math.max(0, last)));
              controller.close();
            };
            init?.signal?.addEventListener('abort', () =>
              controller.error(init.signal?.reason),
            );
            if (hold) {
              hold(end);
            } else {
              end();
            }
          },
        }),
      ),
    changed: () => undefined,
    started: () => void told.push('started'),
    ended: (_: unknown, completed: boolean) =>
      void told.push(completed ? 'completed' : 'stopped'),
  } as unknown as DownloadDeps;
  return { k, deps, calls, told };
}

/** A writable sink that records what it got, whether it was aborted, and how often it was opened. */
function recordingSink() {
  const got = { bytes: 0, aborted: false, closed: false, opened: 0 };
  const stream = new WritableStream<Uint8Array>({
    write(chunk) {
      got.bytes += chunk.length;
    },
    close() {
      got.closed = true;
    },
    abort() {
      got.aborted = true;
    },
  });
  const open = async () => {
    got.opened++;
    return stream;
  };
  return { got, sink: { kind: 'writable' as const, open } };
}

/** A body that drops (a TypeError, as fetch gives) after `after` bytes. */
function droppingBody(body: Uint8Array, after: number) {
  let pulls = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulls++ === 0) {
          controller.enqueue(body.slice(0, after));
        } else {
          controller.error(new TypeError('network error'));
        }
      },
    }),
  );
}

describe('downloadItem and its sink', () => {
  test.each([
    ['opening it rejects', 'open'],
    ['writing to it fails', 'write'],
  ])(
    'a sink that fails (%s), even with a TypeError, ends the download: no new try',
    async (_, where) => {
      const { k, deps, calls } = await scene(false);
      let cancelled = false;
      const fetch = deps.fetch;
      deps.fetch = async (url, init) => {
        const res = await fetch(url, init);
        const reader = res.body!.getReader();
        return new Response(
          new ReadableStream<Uint8Array>({
            async pull(controller) {
              const { done, value } = await reader.read();
              if (done) {
                controller.close();
              } else {
                controller.enqueue(value);
              }
            },
            cancel() {
              cancelled = true;
            },
          }),
        );
      };
      const failure = new TypeError('The disk is gone.');
      const sink = {
        kind: 'writable' as const,
        open: async () => {
          if (where === 'open') {
            throw failure;
          }
          return new WritableStream<Uint8Array>({
            write() {
              throw failure;
            },
          });
        },
      };
      await expect(downloadItem(deps, k, sink)).rejects.toBe(failure);
      expect(calls.urls).toBe(1);
      expect(k.download).toBe(undefined);
      // A sink that never opened leaves no body open. (One that failed
      // writing is cancelled by the pipe, unless storage sent it all.)
      if (where === 'open') {
        expect(cancelled).toBe(true);
      }
    },
  );

  test('a try that drops shows nothing received until the next brings bytes', async () => {
    const { k, deps } = await scene(false);
    const contentKey = k.contentKey!;
    const body = await encryptBytes(contentKey, PLAIN);
    let gets = 0;
    const seen: number[] = [];
    deps.changed = () => {
      if (k.download) {
        seen.push(k.download.received);
      }
    };
    deps.fetch = async () => {
      gets++;
      return gets === 1 ? droppingBody(body, 1000) : new Response(body);
    };
    const done = downloadItem(deps, k, { kind: 'memory' });
    await vi.waitFor(() => expect(seen).toContain(1000));
    // Dropped: back to nothing at once, before the back-off ends.
    await vi.waitFor(() => expect(seen.at(-1)).toBe(0));
    expect(gets).toBe(1);
    await (deps.clock as ReturnType<typeof createTestClock>).advance(
      RECONNECT_BACKOFF[0]!,
    );
    const blob = (await done) as Blob;
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(PLAIN);
    expect(gets).toBe(2);
  });
});

describe('downloadItem', () => {
  test('an authentic body comes out whole, in a Blob of its type', async () => {
    const { k, deps, told } = await scene(false);
    const blob = await downloadItem(deps, k, { kind: 'memory' });
    expect(told).toEqual(['started', 'completed']);
    expect(blob).toBeInstanceOf(Blob);
    expect((blob as Blob).type).toBe('application/pdf');
    expect(new Uint8Array(await (blob as Blob).arrayBuffer())).toEqual(PLAIN);
    expect(k.download).toBe(undefined);
  });

  test('a body that fails at its last chunk gives a memory sink nothing', async () => {
    const { k, deps, told } = await scene(true);
    await expect(downloadItem(deps, k, { kind: 'memory' })).rejects.toThrow(
      "Couldn't decrypt",
    );
    expect(told).toEqual(['started', 'stopped']);
    expect(k.download).toBe(undefined);
  });

  test('a body that fails at its last chunk aborts a writable sink, after its early chunks', async () => {
    const { k, deps } = await scene(true);
    const { got, sink } = recordingSink();
    await expect(downloadItem(deps, k, sink)).rejects.toThrow(
      "Couldn't decrypt",
    );
    // Authentic early chunks went in; the abort tells the sink to drop them.
    expect(got.bytes).toBeGreaterThan(0);
    expect(got.aborted).toBe(true);
    expect(got.closed).toBe(false);
  });

  test('an item it cannot read opens no writable sink and asks for no URL', async () => {
    const { k, deps, calls, told } = await scene(false);
    k.contentKey = undefined;
    const { got, sink } = recordingSink();
    await expect(downloadItem(deps, k, sink)).rejects.toThrow();
    expect(told).toEqual([]);
    expect(got.opened).toBe(0);
    expect(calls.urls).toBe(0);
  });

  test('an item that ends mid-download keeps its key until the download ends, then the key is zeroed', async () => {
    let release = () => {};
    const { k, deps } = await scene(
      false,
      Item_Kind.FILE,
      (r) => (release = r),
    );
    const key = k.contentKey!;
    const download = downloadItem(deps, k, { kind: 'memory' });
    await vi.waitFor(() => expect(k.download?.received).toBeGreaterThan(0));
    // Deleted, or its clipboard closed: no new download, but this one goes on.
    retire(k);
    expect(k.ended).toBe(true);
    expect(key.some((b) => b !== 0)).toBe(true);
    await expect(downloadItem(deps, k, { kind: 'memory' })).rejects.toThrow();
    release();
    const blob = await download;
    expect(new Uint8Array(await (blob as Blob).arrayBuffer())).toEqual(PLAIN);
    expect(key.every((b) => b === 0)).toBe(true);
    expect(k.contentKey).toBe(undefined);
  });

  test('an item that ends with no download running loses its key at once', async () => {
    const { k } = await scene(false);
    const key = k.contentKey!;
    retire(k);
    expect(key.every((b) => b === 0)).toBe(true);
    expect(k.contentKey).toBe(undefined);
  });

  test('a wiped item stops its download (the tab left)', async () => {
    const { k, deps } = await scene(false, Item_Kind.FILE, () => undefined);
    const key = k.contentKey!;
    const download = downloadItem(deps, k, { kind: 'memory' });
    await vi.waitFor(() => expect(k.download?.received).toBeGreaterThan(0));
    wipe(k);
    await expect(download).rejects.toThrow();
    expect(key.every((b) => b === 0)).toBe(true);
  });

  test('a reveal running when its item ends keeps no secret', async () => {
    let release = () => {};
    const { k, deps } = await scene(
      false,
      Item_Kind.SECRET,
      (r) => (release = r),
    );
    const reveal = revealSecret(deps, k);
    reveal.catch(() => undefined);
    await vi.waitFor(() => expect(k.revealing).toBeDefined());
    retire(k);
    release();
    await expect(reveal).rejects.toThrow();
    expect(k.secret).toBe(undefined);
  });

  test('a secret that fails to decrypt is never kept', async () => {
    const { k, deps, told } = await scene(true, Item_Kind.SECRET);
    await expect(revealSecret(deps, k)).rejects.toThrow("Couldn't decrypt");
    expect(told).toEqual(['started', 'stopped']);
    expect(k.secret).toBe(undefined);
  });
});

describe('createItemSeal', () => {
  test('seals one header and one body, never a second', async () => {
    const seal = createItemSeal(Item_Kind.TEXT);
    const header = create(ItemHeaderSchema, { mimeType: 'text/plain' });
    await seal.sealHeader(header);
    await expect(seal.sealHeader(header)).rejects.toThrow(
      'A content key seals one header and one body.',
    );
    await seal.sealBytes(new Uint8Array(10));
    await expect(seal.sealBytes(new Uint8Array(10))).rejects.toThrow(
      'A content key seals one header and one body.',
    );
    expect(() => seal.sealStream(new Blob(['x']).stream())).toThrow(
      'A content key seals one header and one body.',
    );
  });

  test('seals a streamed body again once, only after it streamed, to the same bytes', async () => {
    const plain = new Uint8Array(200_000).map((_, i) => i & 0xff);
    const sealed = async (s: ReadableStream<Uint8Array>) =>
      new Uint8Array(await new Response(s).arrayBuffer());
    const once = createItemSeal(Item_Kind.FILE);
    expect(() => once.resealStream(new Blob([plain]).stream())).toThrow(
      'A content key seals one header and one body.',
    );
    const seal = createItemSeal(Item_Kind.FILE);
    const first = await sealed(seal.sealStream(new Blob([plain]).stream()));
    const again = await sealed(seal.resealStream(new Blob([plain]).stream()));
    expect(again).toEqual(first);
    expect(() => seal.resealStream(new Blob([plain]).stream())).toThrow(
      'A content key seals one header and one body.',
    );
  });

  test('a wiped key is of no use', async () => {
    const seal = createItemSeal(Item_Kind.FILE);
    seal.wipe();
    await expect(
      seal.sealHeader(create(ItemHeaderSchema, { mimeType: 'x' })),
    ).rejects.toThrow('This content key is gone.');
  });
});
