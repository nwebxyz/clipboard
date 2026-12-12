import type { Interceptor } from '@connectrpc/connect';
import {
  type CreateItemResponse,
  type Event,
  Item_State,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import { createTestWorld, type TestWorld } from '../mock/testing/world.js';
import { REBUILD_MS } from './items/items.js';
import { deviceIdOf } from './testing/joining.js';
import { itemOf, KB, lastMine, sample, until } from './testing/items.js';
import type { Engine } from './types.js';

/*
 * Items when the server misbehaves or is slow: an upload outlives a slow
 * rebuild after a reconnect, and parts that don't fit the declared size fail
 * the item before a byte goes.
 */

const SECOND = 1000;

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
  test('one the stream sends again only after REBUILD_MS still finishes, and is never cancelled', async () => {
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

    await world.clock.advance(REBUILD_MS + SECOND);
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
    ['too small to cover it', 1n],
    ['larger than any part may be', 1n << 40n],
  ])(
    'a part_size %s fails the item, cancels it and puts nothing',
    async (_, partSize) => {
      const world = createTestWorld();
      const rewrite: Interceptor = (next) => async (req) => {
        const res = await next(req);
        if (req.method.name === 'CreateItem' && !res.stream) {
          const msg = res.message as CreateItemResponse;
          msg.partSize = partSize;
          if (partSize > 1n) msg.partCount = 1;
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
      expect(world.server.debug.calls('storage.put')).toBe(0);
      expect(world.server.debug.calls('CancelItem')).toBe(1);
    },
  );
});
