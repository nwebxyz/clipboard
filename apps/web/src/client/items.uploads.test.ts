import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import { Item_State } from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import {
  createTestWorld,
  type DeviceOptions,
  type MockServerOptions,
  type TestWorld,
} from '../mock/testing/world.js';
import { clipboardOf } from './testing/engine.js';
import {
  digest,
  itemOf,
  KB,
  lastMine,
  sample,
  settle,
  until,
} from './testing/items.js';
import {
  CHECK_CODE,
  deviceIdOf,
  joinAndReveal,
  rowOf,
} from './testing/joining.js';
import type { Engine } from './types.js';

/*
 * Uploads (docs/items.md, "Adding an item" and "An item"): a short text or
 * secret takes three calls, a part sent again after a dropped connection is
 * the very ciphertext sent before, and a cancel that didn't reach the API is
 * sent again once the stream is back.
 */

const SECOND = 1000;

async function open(
  world: TestWorld,
  name: string,
  o: Omit<DeviceOptions, 'name'> = {},
): Promise<Engine> {
  const engine = await world.device({ name, ...o });
  await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));
  return engine;
}

/** Mango owns a clipboard and Kiwi joined it with the code. */
async function joined(
  opts: Partial<MockServerOptions> = {},
  owner: Omit<DeviceOptions, 'name'> = {},
) {
  const world = createTestWorld(opts);
  const mango = await open(world, 'Mango', owner);
  const kiwi = await open(world, 'Kiwi');
  const id = await mango.startClipboard([]);
  await joinAndReveal(kiwi, id, clipboardOf(mango, id).clipboard.code);
  await vi.waitFor(() =>
    expect(rowOf(mango, id, kiwi).checkCode).toMatch(CHECK_CODE),
  );
  await mango.approve(id, rowOf(mango, id, kiwi).member.id);
  await vi.waitFor(() =>
    expect(clipboardOf(kiwi, id).join?.phase).toBe('joined'),
  );
  return { world, owner: mango, joiner: kiwi, id };
}

describe('a short text or secret takes three calls', () => {
  test.each(['text', 'secret'] as const)(
    'a %s: create, upload, complete, and no progress report',
    async (kind) => {
      const { world, owner, joiner, id } = await joined();
      await owner.addItems(id, [{ kind, text: 'Boarding at gate 12' }]);
      const sent = lastMine(owner, id);
      await until(world.clock, () =>
        expect(itemOf(joiner, id, sent.item.id)?.item.state).toBe(
          Item_State.READY,
        ),
      );
      // Long enough for any late report to have gone out.
      await world.clock.advance(5 * SECOND);
      const calls = (m: string) => world.server.debug.calls(m);
      expect(calls('CreateItem')).toBe(1);
      expect(calls('storage.put')).toBe(1);
      expect(calls('CompleteItem')).toBe(1);
      expect(calls('UpdateUploadProgress')).toBe(0);
      expect(calls('GetUploadUrls')).toBe(0);
    },
  );
});

describe('a part sent again is the same ciphertext', () => {
  test('a part whose PUT dropped goes again with byte-identical bytes, never sealed again', async () => {
    const bodies: Uint8Array[] = [];
    let dropped = false;
    // The connection drops under the first PUT of part 2: no answer comes.
    const wrapFetch =
      (storage: typeof fetch): typeof fetch =>
      async (input, init) => {
        const url = new URL(String(input));
        if (init?.method === 'PUT' && url.pathname.endsWith('/2')) {
          bodies.push(new Uint8Array(init.body as Uint8Array));
          if (!dropped) {
            dropped = true;
            throw new TypeError('Failed to fetch');
          }
        }
        return storage(input, init);
      };
    const { world, owner, joiner, id } = await joined({}, { wrapFetch });
    const bytes = sample(600 * KB);
    await owner.addItems(id, [
      { kind: 'file', file: new File([bytes], 'report.pdf') },
    ]);
    const sent = lastMine(owner, id);
    await until(world.clock, () =>
      expect(itemOf(joiner, id, sent.item.id)).toMatchObject({
        readable: true,
        item: { state: Item_State.READY },
      }),
    );
    expect(bodies).toHaveLength(2);
    expect(await digest(bodies[1]!)).toBe(await digest(bodies[0]!));
    const blob = await settle(
      world.clock,
      joiner.download(sent.item.id, { kind: 'memory' }),
    );
    expect(await digest(blob as Blob)).toBe(await digest(bytes));
  });
});

describe('a cancel that never reached the API', () => {
  /** Loses the first CancelItem on its way: the API never gets it. */
  function loseFirstCancel(): Interceptor {
    let lost = false;
    return (next) => async (req) => {
      if (req.method.name === 'CancelItem' && !lost) {
        lost = true;
        throw new ConnectError('The connection dropped.', Code.Unavailable);
      }
      return next(req);
    };
  }

  test('is sent again once the stream is back, and readers see it cancelled', async () => {
    // Parts take 20 clock seconds: the upload is still running.
    const { world, owner, joiner, id } = await joined(
      { storageDelayMs: 20 * SECOND },
      { intercept: loseFirstCancel() },
    );
    await owner.addItems(id, [
      { kind: 'file', file: new File([sample(600 * KB)], 'big.bin') },
    ]);
    const up = lastMine(owner, id);
    await until(world.clock, () =>
      expect(itemOf(joiner, id, up.item.id)?.item.state).toBe(
        Item_State.UPLOADING,
      ),
    );
    // Taken in hand: the engine sends it again by itself.
    await owner.cancelItem(up.item.id);
    expect(world.server.debug.calls('CancelItem')).toBe(0);

    const [stream] = world.server.debug.streams(deviceIdOf(owner));
    world.server.debug.dropStream(stream!.id);
    await until(world.clock, () => {
      expect(itemOf(joiner, id, up.item.id)?.item.state).toBe(
        Item_State.CANCELLED,
      );
      expect(itemOf(owner, id, up.item.id)?.item.state).toBe(
        Item_State.CANCELLED,
      );
    });
    expect(world.server.debug.calls('CancelItem')).toBe(1);
    expect(world.server.debug.calls('CompleteItem')).toBe(0);
  });

  test('is sent again when the item shows as uploading again', async () => {
    const { world, owner, joiner, id } = await joined(
      { storageDelayMs: 20 * SECOND },
      { intercept: loseFirstCancel() },
    );
    await owner.addItems(id, [
      { kind: 'file', file: new File([sample(600 * KB)], 'big.bin') },
    ]);
    const up = lastMine(owner, id);
    await owner.cancelItem(up.item.id);
    expect(world.server.debug.calls('CancelItem')).toBe(0);

    // A second member joins: the owner tab wraps the upload's key for it, and
    // the item's next event shows it still uploading.
    const lychee = await open(world, 'Lychee');
    await joinAndReveal(lychee, id, clipboardOf(owner, id).clipboard.code);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, lychee).checkCode).toMatch(CHECK_CODE),
    );
    await owner.approve(id, rowOf(owner, id, lychee).member.id);
    await until(world.clock, () =>
      expect(itemOf(joiner, id, up.item.id)?.item.state).toBe(
        Item_State.CANCELLED,
      ),
    );
    expect(world.server.debug.calls('CancelItem')).toBe(1);
  });
});
