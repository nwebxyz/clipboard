import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import {
  COMPLETE_ITEM_RETRIES,
  PART_RETRIES,
  PART_UPLOADS_AT_ONCE,
  RECONNECT_BACKOFF,
} from '@clipboard/config';
import {
  type Event,
  Item_State,
  ItemError_Reason,
  ItemErrorSchema,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import {
  createTestWorld,
  type DeviceOptions,
  type MockServerOptions,
  reconnected,
  type TestWorld,
} from '../mock/testing/world';
import { clipboardOf } from './testing/engine';
import {
  digest,
  itemOf,
  KB,
  lastMine,
  sample,
  settle,
  until,
} from './testing/items';
import {
  CHECK_CODE,
  deviceIdOf,
  joinAndReveal,
  rowOf,
} from './testing/joining';
import type { Engine } from './types';

/*
 * Uploads (docs/items.md, "Adding an item" and "An item"): a short text or
 * secret takes three calls, a dropped connection fails nothing (it isn't
 * counted, error answers are), a part sent again after a dropped connection
 * is the very ciphertext sent before, a cancel that didn't reach the API is
 * sent again once the stream is back, and a part storage lost after it
 * confirmed it goes again only as the very ciphertext first sent: a file
 * that changed meanwhile is cancelled.
 */

const SECOND = 1000;
/** How far the clock moves at a time while watching streams open. */
const STEP = 250;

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

  test('a bare not_found answer while the stream is open: the stream is reopened, and the cancel goes again once it shows the item uploading', async () => {
    // The first CancelItem is answered not_found before it reaches the API:
    // about the stream, as a proxy holding a dead connection might answer.
    let answered = false;
    const intercept: Interceptor = (next) => async (req) => {
      if (req.method.name === 'CancelItem' && !answered) {
        answered = true;
        throw new ConnectError('Unknown item.', Code.NotFound);
      }
      return next(req);
    };
    const { world, owner, id } = await joined(
      { storageDelayMs: 20 * SECOND },
      { intercept },
    );
    await owner.addItems(id, [
      { kind: 'file', file: new File([sample(600 * KB)], 'big.bin') },
    ]);
    const up = lastMine(owner, id);
    await until(world.clock, () =>
      expect(itemOf(owner, id, up.item.id)?.item.id).not.toMatch(/^local:/),
    );
    const itemId = lastMine(owner, id).item.id;
    const [old] = world.server.debug.streams(deviceIdOf(owner));
    await owner.cancelItem(itemId);
    // Not dropped: the item may still be there.
    expect(itemOf(owner, id, itemId)).toBeDefined();

    await reconnected(world, owner, old!.id);
    await until(world.clock, () =>
      expect(itemOf(owner, id, itemId)?.item.state).toBe(Item_State.CANCELLED),
    );
    expect(world.server.debug.calls('CancelItem')).toBe(1);
  });

  test('a bare not_found that comes again on each reopened stream: each check waits the next back-off step, and they end once the item is swept', async () => {
    // Once `forgotten` names it, the API knows the item no more: CancelItem
    // answers not_found, and no stream sends it.
    const forgotten = { itemId: '' };
    // The owner tab's streams: asked for, and connected (it got `connected`).
    const streams = { asked: 0, connected: 0 };
    async function* unforgotten(events: AsyncIterable<Event>) {
      for await (const e of events) {
        if (e.event.case === 'connected') {
          streams.connected++;
        }
        const item = e.event.case === 'item' ? e.event.value : undefined;
        if (item?.id !== forgotten.itemId) {
          yield e;
        }
      }
    }
    const { world, owner, id } = await joined(
      { storageDelayMs: 20 * SECOND },
      {
        intercept: (next) => async (req) => {
          if (req.method.name === 'CancelItem' && forgotten.itemId !== '') {
            throw new ConnectError('Unknown item.', Code.NotFound);
          }
          if (req.method.name === 'Subscribe') {
            streams.asked++;
          }
          const res = await next(req);
          if (!res.stream) {
            return res;
          }
          return {
            ...res,
            message: unforgotten(res.message as AsyncIterable<Event>),
          };
        },
      },
    );
    await owner.addItems(id, [
      { kind: 'file', file: new File([sample(600 * KB)], 'big.bin') },
    ]);
    const up = lastMine(owner, id);
    await until(world.clock, () =>
      expect(itemOf(owner, id, up.item.id)?.item.id).not.toMatch(/^local:/),
    );
    const itemId = lastMine(owner, id).item.id;
    let count = world.server.debug.calls('Subscribe');
    forgotten.itemId = itemId;
    await owner.cancelItem(itemId);

    // Each new stream sends the cancel again, which finds nothing: the
    // stream is checked again, paced, until the item, which no stream sends,
    // is swept ITEM_REBUILD_WAIT after a stream opened.
    const opened: number[] = [];
    const end = world.clock.now() + 2 * 60 * SECOND;
    while (world.clock.now() < end) {
      await world.clock.advance(STEP);
      const now = world.server.debug.calls('Subscribe');
      if (now !== count) {
        opened.push(world.clock.now());
      }
      count = now;
      // A stream connects in no time, next to seconds of back-off. But the
      // clock gives the tab a real turn only after a timer it runs, so alone
      // this loop moves time on while a stream connects: the further, the
      // busier the machine. So time stands still until the tab has every
      // stream it asked for, and one turn more for what that set off: the
      // cancel again, its answer and the next check.
      await vi.waitFor(() => expect(streams.connected).toBe(streams.asked), {
        interval: 2,
        timeout: 10 * SECOND,
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    const gaps = opened.slice(1).map((t, i) => t - opened[i]!);
    expect(gaps.length).toBeGreaterThan(0);
    // Never closer than the first step; a minute and more of quiet at the end.
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(RECONNECT_BACKOFF[0]!);
    expect(end - opened.at(-1)!).toBeGreaterThan(60 * SECOND);
    expect(itemOf(owner, id, itemId)).toBe(undefined);
    expect(opened.length).toBeLessThanOrEqual(RECONNECT_BACKOFF.length + 2);
  });
});

/** The item as `engine` sees it once it's no longer uploading. */
async function ended(
  world: TestWorld,
  engine: Engine,
  id: string,
  itemId: string,
) {
  await until(world.clock, () => {
    const state = itemOf(engine, id, itemId)?.item.state;
    expect(state).toBeDefined();
    expect(state).not.toBe(Item_State.UPLOADING);
  });
  return itemOf(engine, id, itemId);
}

describe('a part storage confirmed but lost', () => {
  /**
   * Storage answers the first PUT of part 2 as if it kept it, but doesn't:
   * CompleteItem then lists it missing. Records every body sent for part 2,
   * and how many PUTs each part had.
   */
  function losePart2(bodies: Uint8Array[], puts = new Map<string, number>()) {
    let lost = false;
    return (storage: typeof fetch): typeof fetch =>
      async (input, init) => {
        const url = new URL(String(input));
        if (init?.method === 'PUT') {
          const part = url.pathname.split('/').at(-1)!;
          puts.set(part, (puts.get(part) ?? 0) + 1);
          if (part === '2') {
            bodies.push(new Uint8Array(init.body as Uint8Array));
            if (!lost) {
              lost = true;
              return new Response(null, { status: 200 });
            }
          }
        }
        return storage(input, init);
      };
  }

  /** A file whose bytes are `first` when read once, and `later` after that. */
  class ChangingFile extends File {
    reads = 0;
    constructor(
      private readonly first: Uint8Array<ArrayBuffer>,
      private readonly later: Uint8Array<ArrayBuffer>,
      name: string,
    ) {
      super([first], name);
    }
    override stream(): ReadableStream<Uint8Array<ArrayBuffer>> {
      this.reads++;
      return new Blob([this.reads === 1 ? this.first : this.later]).stream();
    }
  }

  test('only the part CompleteItem lists goes again, the very ciphertext first sent, and the item completes', async () => {
    const bodies: Uint8Array[] = [];
    const puts = new Map<string, number>();
    const { world, owner, joiner, id } = await joined(
      {},
      { wrapFetch: losePart2(bodies, puts) },
    );
    const bytes = sample(600 * KB);
    await owner.addItems(id, [
      { kind: 'file', file: new File([bytes], 'report.pdf') },
    ]);
    const sent = lastMine(owner, id);
    const final = await ended(world, joiner, id, sent.item.id);
    expect(final).toMatchObject({
      readable: true,
      item: { state: Item_State.READY },
    });
    expect(world.server.debug.calls('CompleteItem')).toBe(2);
    expect(Object.fromEntries(puts)).toEqual({ '1': 1, '2': 2, '3': 1 });
    expect(bodies).toHaveLength(2);
    expect(await digest(bodies[1]!)).toBe(await digest(bodies[0]!));
    const blob = await settle(
      world.clock,
      joiner.download(sent.item.id, { kind: 'memory' }),
    );
    expect(await digest(blob as Blob)).toBe(await digest(bytes));
  });

  test('a file that changed before it is sent again is cancelled, and the changed part never goes', async () => {
    const bodies: Uint8Array[] = [];
    const { world, owner, joiner, id } = await joined(
      {},
      { wrapFetch: losePart2(bodies) },
    );
    const bytes = sample(600 * KB);
    const changed = new Uint8Array(bytes);
    // In part 2's ciphertext: chunk 6 (plaintext from 384 KiB on).
    changed[400 * KB] = changed[400 * KB]! ^ 0xff;
    const file = new ChangingFile(bytes, changed, 'report.pdf');
    await owner.addItems(id, [{ kind: 'file', file }]);
    const sent = lastMine(owner, id);
    const final = await ended(world, joiner, id, sent.item.id);
    expect(final?.item.state).toBe(Item_State.CANCELLED);
    expect(itemOf(owner, id, sent.item.id)).toMatchObject({
      item: { state: Item_State.CANCELLED },
      upload: { failed: 'changed' },
    });
    expect(file.reads).toBe(2);
    expect(bodies).toHaveLength(1);
    expect(world.server.debug.calls('CompleteItem')).toBe(1);
    expect(world.server.debug.calls('CancelItem')).toBe(1);
  });

  test.each([
    ['empty', []],
    ['part 0', [0]],
    ['a part past the last', [4]],
  ])(
    'a list that names no part of the item (%s) sends nothing, and counts toward COMPLETE_ITEM_RETRIES',
    async (_, missingParts) => {
      let answered = 0;
      // The API's answer to every CompleteItem: incomplete, with this list.
      const intercept: Interceptor = (next) => async (req) => {
        if (req.method.name !== 'CompleteItem') {
          return next(req);
        }
        answered++;
        throw new ConnectError(
          'A part is missing.',
          Code.FailedPrecondition,
          undefined,
          [
            {
              desc: ItemErrorSchema,
              value: {
                reason: ItemError_Reason.UPLOAD_INCOMPLETE,
                missingParts,
              },
            },
          ],
        );
      };
      const { world, owner, joiner, id } = await joined({}, { intercept });
      await owner.addItems(id, [
        { kind: 'file', file: new File([sample(600 * KB)], 'report.pdf') },
      ]);
      const sent = lastMine(owner, id);
      const final = await ended(world, joiner, id, sent.item.id);
      expect(final?.item.state).toBe(Item_State.CANCELLED);
      expect(itemOf(owner, id, sent.item.id)?.upload?.failed).toBe('network');
      expect(answered).toBe(COMPLETE_ITEM_RETRIES + 1);
      // Three parts, each sent once.
      expect(world.server.debug.calls('storage.put')).toBe(3);
    },
  );
});

describe('a dropped connection fails nothing', () => {
  const MINUTE = 60 * SECOND;

  /** What a call gets when no answer comes: connect-web wraps fetch's TypeError. */
  const noAnswer = () => ConnectError.from(new TypeError('Failed to fetch'));

  test('a part that gets no answer more often than PART_RETRIES goes on, uncounted, and the item completes', async () => {
    const drops = PART_RETRIES + 3;
    let puts = 0;
    const wrapFetch =
      (storage: typeof fetch): typeof fetch =>
      async (input, init) => {
        const url = new URL(String(input));
        if (init?.method === 'PUT' && url.pathname.endsWith('/2')) {
          if (++puts <= drops) {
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
    // Past every back-off step at once, rather than a look at a time.
    await world.clock.advance(2 * MINUTE);
    const final = await ended(world, joiner, id, sent.item.id);
    expect(final).toMatchObject({
      readable: true,
      item: { state: Item_State.READY },
    });
    expect(puts).toBe(drops + 1);
    expect(world.server.debug.calls('CancelItem')).toBe(0);
    const blob = await settle(
      world.clock,
      joiner.download(sent.item.id, { kind: 'memory' }),
    );
    expect(await digest(blob as Blob)).toBe(await digest(bytes));
  });

  test('an upload rides out its network and stream being away for minutes, and completes once the stream is back', async () => {
    const net = { down: false, failed: 0 };
    const intercept: Interceptor = (next) => async (req) => {
      if (net.down) {
        net.failed++;
        throw noAnswer();
      }
      return next(req);
    };
    const wrapFetch =
      (storage: typeof fetch): typeof fetch =>
      async (input, init) => {
        if (net.down) {
          net.failed++;
          throw new TypeError('Failed to fetch');
        }
        return storage(input, init);
      };
    // Slow parts, and more of them than go at once, so the upload is still
    // under way when the network goes; the API keeps the upload for longer
    // than the network is away.
    const { world, owner, joiner, id } = await joined(
      { storageDelayMs: 2 * SECOND, presenceTtlMs: 10 * MINUTE },
      { intercept, wrapFetch },
    );
    const bytes = sample((2 * PART_UPLOADS_AT_ONCE + 1) * 256 * KB);
    await owner.addItems(id, [
      { kind: 'file', file: new File([bytes], 'report.pdf') },
    ]);
    const sent = lastMine(owner, id);
    // Some parts landed, and more are on their way.
    await until(world.clock, () => {
      const now = itemOf(owner, id, sent.item.id);
      expect(now?.item.state).toBe(Item_State.UPLOADING);
      expect(now?.upload?.sent).toBeGreaterThan(0);
    });

    net.down = true;
    const [stream] = world.server.debug.streams(deviceIdOf(owner));
    world.server.debug.dropStream(stream!.id);
    await world.clock.advance(3 * MINUTE);
    // Far more than three tries got no answer, and nothing failed.
    expect(net.failed).toBeGreaterThan(PART_RETRIES + 1);
    const during = itemOf(owner, id, sent.item.id);
    expect(during?.item.state).toBe(Item_State.UPLOADING);
    expect(during?.upload?.failed).toBe(undefined);

    net.down = false;
    // Past the longest back-off step at once, rather than a look at a time.
    await world.clock.advance(MINUTE);
    const final = await ended(world, joiner, id, sent.item.id);
    expect(final).toMatchObject({
      readable: true,
      item: { state: Item_State.READY },
    });
    expect(world.server.debug.calls('CancelItem')).toBe(0);
    const blob = await settle(
      world.clock,
      joiner.download(sent.item.id, { kind: 'memory' }),
    );
    expect(await digest(blob as Blob)).toBe(await digest(bytes));
  });

  test('error answers from storage still end it after PART_RETRIES, as before', async () => {
    const { world, owner, joiner, id } = await joined();
    world.server.debug.failNextPartUploads(PART_RETRIES + 1, 2);
    await owner.addItems(id, [
      { kind: 'file', file: new File([sample(600 * KB)], 'report.pdf') },
    ]);
    const sent = lastMine(owner, id);
    const final = await ended(world, joiner, id, sent.item.id);
    expect(final?.item.state).toBe(Item_State.CANCELLED);
    expect(itemOf(owner, id, sent.item.id)?.upload?.failed).toBe('network');
    expect(world.server.debug.calls('CompleteItem')).toBe(0);
  });

  test('unavailable answers to CompleteItem still end it after COMPLETE_ITEM_RETRIES, as before', async () => {
    let refused = 0;
    const intercept: Interceptor = (next) => async (req) => {
      if (req.method.name === 'CompleteItem') {
        refused++;
        throw new ConnectError('The API is briefly away.', Code.Unavailable);
      }
      return next(req);
    };
    const { world, owner, joiner, id } = await joined({}, { intercept });
    await owner.addItems(id, [
      { kind: 'file', file: new File([sample(600 * KB)], 'report.pdf') },
    ]);
    const sent = lastMine(owner, id);
    const final = await ended(world, joiner, id, sent.item.id);
    expect(final?.item.state).toBe(Item_State.CANCELLED);
    expect(itemOf(owner, id, sent.item.id)?.upload?.failed).toBe('network');
    expect(refused).toBe(COMPLETE_ITEM_RETRIES + 1);
  });
});
