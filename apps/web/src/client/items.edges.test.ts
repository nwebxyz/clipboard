import { create } from '@bufbuild/protobuf';
import type { Interceptor } from '@connectrpc/connect';
import {
  type CreateItemRequest,
  type CreateItemResponse,
  type Event,
  Event_LimitsSchema,
  Item_State,
} from '@clipboard/proto-gen';
import { ITEM_MAX_PARTS, ITEM_REBUILD_WAIT } from '@clipboard/config';
import { describe, expect, test, vi } from 'vitest';
import { createTestWorld, type TestWorld } from '../mock/testing/world.js';
import { deviceIdOf } from './testing/joining.js';
import { itemOf, KB, lastMine, sample, until } from './testing/items.js';
import type { Engine } from './types.js';

/*
 * Items when the server misbehaves or is slow: an upload outlives a slow
 * rebuild after a reconnect, and parts that don't fit the declared size fail
 * the item before a byte goes.
 */

const SECOND = 1000;
const MiB = 1024 * KB;

/** A file that says it holds `size` bytes. Nothing may read it. */
function fileOfSize(size: number, name: string): File {
  const file = new File([], name);
  Object.defineProperty(file, 'size', { value: size });
  return file;
}

/** Every tier may send items up to 1 GiB. */
function largeItems() {
  const tier = create(Event_LimitsSchema, {
    maxItemSize: 1024n * BigInt(MiB),
    clipboardMaxDevices: 3,
    maxClipboards: 1,
    clipboardMaxItems: 100,
    clipboardMaxUploadedItems: 300,
  });
  return { anonymous: tier, free: tier, paid: tier };
}

async function open(world: TestWorld, intercept?: Interceptor) {
  const engine = await world.device({ name: 'Mango', intercept });
  await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));
  return engine;
}

/** Drops the stream's events for the items in `hidden`. */
function hideItems() {
  const hidden = new Set<string>();
  async function* filter(events: AsyncIterable<Event>) {
    for await (const e of events) {
      if (e.event.case === 'item' && hidden.has(e.event.value.id)) continue;
      yield e;
    }
  }
  const intercept: Interceptor = (next) => async (req) => {
    const res = await next(req);
    if (!res.stream) return res;
    return { ...res, message: filter(res.message as AsyncIterable<Event>) };
  };
  return { hidden, intercept };
}

async function dropStream(world: TestWorld, engine: Engine) {
  const [stream] = world.server.debug.streams(deviceIdOf(engine));
  world.server.debug.dropStream(stream!.id);
  await vi.waitFor(() =>
    expect(engine.getState().connection).toBe('reconnecting'),
  );
}

describe('an upload across a slow rebuild', () => {
  test('one the stream sends again only after ITEM_REBUILD_WAIT still finishes, and is never cancelled', async () => {
    // Parts take 20 clock seconds.
    const world = createTestWorld({ storageDelayMs: 20 * SECOND });
    const { hidden, intercept } = hideItems();
    const owner = await open(world, intercept);
    const id = await owner.startClipboard([]);
    await owner.addItems(id, [
      { kind: 'file', file: new File([sample(600 * KB)], 'slow.bin') },
    ]);
    const up = lastMine(owner, id);
    // The new stream won't send it again in time.
    hidden.add(up.item.id);
    await dropStream(world, owner);
    await world.clock.advance(SECOND);
    await vi.waitFor(() => expect(owner.getState().connection).toBe('open'));

    await world.clock.advance(ITEM_REBUILD_WAIT + SECOND);
    // Still shown, still uploading, not failed.
    const still = itemOf(owner, id, up.item.id);
    expect(still?.item.state).toBe(Item_State.UPLOADING);
    expect(still?.upload).toEqual({ sent: 0, total: Number(up.item.size) });
    await until(world.clock, () =>
      expect(itemOf(owner, id, up.item.id)?.item.state).toBe(Item_State.READY),
    );
    expect(world.server.debug.calls('CompleteItem')).toBe(1);
    expect(world.server.debug.calls('CancelItem')).toBe(0);
  });
});

describe("the server's parts are checked against the declared size", () => {
  test.each([
    // Its three parts of 1 byte can't cover 600 KB.
    ['too small to cover it', new File([sample(600 * KB)], 'f.bin'), 1n, 3],
    // Two parts cover 200 MiB, but each would be a 128 MiB buffer.
    [
      'over the cap, in several parts',
      fileOfSize(200 * MiB, 'big.bin'),
      128n * BigInt(MiB),
      2,
    ],
  ])(
    'a part_size %s fails the item, cancels it and puts nothing',
    async (_, file, partSize, partCount) => {
      const world = createTestWorld({ limits: largeItems() });
      const rewrite: Interceptor = (next) => async (req) => {
        const res = await next(req);
        if (req.method.name === 'CreateItem' && !res.stream) {
          const msg = res.message as CreateItemResponse;
          msg.partSize = partSize;
          msg.partCount = partCount;
        }
        return res;
      };
      const owner = await open(world, rewrite);
      const id = await owner.startClipboard([{ kind: 'file', file }]);
      const up = lastMine(owner, id);
      await until(world.clock, () =>
        expect(itemOf(owner, id, up.item.id)).toMatchObject({
          upload: { failed: 'network' },
          item: { state: Item_State.CANCELLED },
        }),
      );
      expect(world.server.debug.calls('storage.put')).toBe(0);
      expect(world.server.debug.calls('CancelItem')).toBe(1);
    },
  );

  test('parts of 1 byte, one per byte of the item, are refused before any URL is asked for', async () => {
    const world = createTestWorld({ limits: largeItems() });
    let declared = 0;
    const rewrite: Interceptor = (next) => async (req) => {
      const res = await next(req);
      if (req.method.name === 'CreateItem' && !res.stream) {
        // They fit the declared size exactly, but are far too many.
        declared = Number((req.message as CreateItemRequest).size);
        const msg = res.message as CreateItemResponse;
        msg.partSize = 1n;
        msg.partCount = declared;
      }
      return res;
    };
    const owner = await open(world, rewrite);
    const id = await owner.startClipboard([
      { kind: 'file', file: new File([sample(600 * KB)], 'f.bin') },
    ]);
    const up = lastMine(owner, id);
    await until(world.clock, () =>
      expect(itemOf(owner, id, up.item.id)).toMatchObject({
        upload: { failed: 'network' },
        item: { state: Item_State.CANCELLED },
      }),
    );
    expect(declared).toBeGreaterThan(ITEM_MAX_PARTS);
    expect(world.server.debug.calls('GetUploadUrls')).toBe(0);
    expect(world.server.debug.calls('storage.put')).toBe(0);
    expect(world.server.debug.calls('CancelItem')).toBe(1);
  });

  test('a small item still goes when ITEM_PART_SIZE is above the cap: its one part is the item', async () => {
    const world = createTestWorld({ partSize: 128 * MiB });
    const owner = await open(world);
    const id = await owner.startClipboard([
      { kind: 'file', file: new File([sample(600 * KB)], 'f.bin') },
    ]);
    const up = lastMine(owner, id);
    await until(world.clock, () =>
      expect(itemOf(owner, id, up.item.id)?.item.state).toBe(Item_State.READY),
    );
    expect(world.server.debug.calls('storage.put')).toBe(1);
  });
});
