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
import { describe, expect, test } from 'vitest';
import { type DownloadDeps, downloadItem, revealSecret } from './download.js';
import { newKnown } from './memory.js';
import { createItemSeal } from './seal.js';

/*
 * A download that fails to decrypt late has already handed out authentic
 * early chunks: all of it goes. A seal is used once.
 */

/** Two whole chunks and a bit, so the first ones check out before the last fails. */
const PLAIN = new Uint8Array(2 * CHUNK_SIZE + 100).map((_, i) => i & 0xff);

async function scene(tamper: boolean, kind = Item_Kind.FILE) {
  const contentKey = generateContentKey();
  const body = await encryptBytes(contentKey, PLAIN);
  // The last byte is in the last chunk's tag.
  if (tamper) body[body.length - 1]! ^= 1;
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
  const deps = {
    client: {
      getDownloadUrl: async () => {
        calls.urls++;
        return { url: 'https://storage.invalid/item-1' };
      },
    },
    ready: { streamId: async () => 'stream-1' },
    // A body in pieces, as storage streams it.
    fetch: async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            for (let i = 0; i < body.length; i += 50_000) {
              controller.enqueue(body.slice(i, i + 50_000));
            }
            controller.close();
          },
        }),
      ),
    changed: () => undefined,
    started: () => undefined,
  } as unknown as DownloadDeps;
  return { k, deps, calls };
}

/** A writable sink that records what it got, and whether it was aborted. */
function recordingSink() {
  const got = { bytes: 0, aborted: false, closed: false };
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
  return { got, sink: { kind: 'writable' as const, stream } };
}

describe('downloadItem', () => {
  test('an authentic body comes out whole, in a Blob of its type', async () => {
    const { k, deps } = await scene(false);
    const blob = await downloadItem(deps, k, { kind: 'memory' });
    expect(blob).toBeInstanceOf(Blob);
    expect((blob as Blob).type).toBe('application/pdf');
    expect(new Uint8Array(await (blob as Blob).arrayBuffer())).toEqual(PLAIN);
    expect(k.download).toBe(undefined);
  });

  test('a body that fails at its last chunk gives a memory sink nothing', async () => {
    const { k, deps } = await scene(true);
    await expect(downloadItem(deps, k, { kind: 'memory' })).rejects.toThrow(
      "Couldn't decrypt",
    );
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

  test('an item it cannot read aborts a writable sink and asks for no URL', async () => {
    const { k, deps, calls } = await scene(false);
    k.contentKey = undefined;
    const { got, sink } = recordingSink();
    await expect(downloadItem(deps, k, sink)).rejects.toThrow();
    expect(got.aborted).toBe(true);
    expect(calls.urls).toBe(0);
  });

  test('a secret that fails to decrypt is never kept', async () => {
    const { k, deps } = await scene(true, Item_Kind.SECRET);
    await expect(revealSecret(deps, k)).rejects.toThrow("Couldn't decrypt");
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

  test('a wiped key is of no use', async () => {
    const seal = createItemSeal(Item_Kind.FILE);
    seal.wipe();
    await expect(
      seal.sealHeader(create(ItemHeaderSchema, { mimeType: 'x' })),
    ).rejects.toThrow('This content key is gone.');
  });
});
