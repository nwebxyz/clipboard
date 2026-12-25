import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import { Item_State } from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import {
  createTestWorld,
  type DeviceOptions,
  type TestWorld,
} from '../mock/testing/world';
import { clipboardOf } from './testing/engine';
import { itemOf, KB, lastMine, sample, settle, until } from './testing/items';
import { CHECK_CODE, joinAndReveal, rowOf } from './testing/joining';
import type { Engine, NewItem } from './types';

/*
 * What "downloaded" means to whoever sent an item (docs/items.md,
 * "Downloading"): the reader's tab has all of it, decrypted, and said so. A
 * download under way, one that failed and one that was cancelled aren't.
 */

const MEMORY = { kind: 'memory' } as const;

async function open(
  world: TestWorld,
  name: string,
  o: Omit<DeviceOptions, 'name'> = {},
): Promise<Engine> {
  const engine = await world.device({ name, ...o });
  await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));
  return engine;
}

/** Mango owns a clipboard that Kiwi joined. */
async function joined(kiwi: Omit<DeviceOptions, 'name'> = {}) {
  const world = createTestWorld();
  const owner = await open(world, 'Mango');
  const joiner = await open(world, 'Kiwi', kiwi);
  const id = await owner.startClipboard([]);
  await joinAndReveal(joiner, id, clipboardOf(owner, id).clipboard.code);
  await vi.waitFor(() =>
    expect(rowOf(owner, id, joiner).checkCode).toMatch(CHECK_CODE),
  );
  const memberId = rowOf(owner, id, joiner).member.id;
  await owner.approve(id, memberId);
  await vi.waitFor(() =>
    expect(clipboardOf(joiner, id).join?.phase).toBe('joined'),
  );

  /** `from` adds `item`; its ID once `to` can read it. */
  async function send(from: Engine, to: Engine, item: NewItem) {
    await from.addItems(id, [item]);
    const itemId = lastMine(from, id).item.id;
    await until(world.clock, () => {
      const ready = { item: { state: Item_State.READY } };
      expect(itemOf(to, id, itemId)).toMatchObject({
        ...ready,
        readable: true,
      });
      expect(itemOf(from, id, itemId)).toMatchObject(ready);
    });
    return itemId;
  }
  /** What the sender sees of the item's one reader. */
  const reader = (sender: Engine, itemId: string) =>
    itemOf(sender, id, itemId)?.item.readers[0];
  const log = (engine: Engine) =>
    clipboardOf(engine, id)
      .log.filter((e) => e.kind === 'downloaded')
      .map(({ memberId: who, itemId }) => ({ who, itemId }));
  return { world, owner, joiner, id, memberId, send, reader, log };
}

const report: NewItem = {
  kind: 'file',
  file: new File([sample(300 * KB)], 'report.pdf'),
};

/** Storage's answers to downloads wait until `release`. */
function held() {
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const wrapFetch =
    (storage: typeof fetch): typeof fetch =>
    async (input, init) => {
      if (init?.method !== 'PUT') {
        await gate;
        init?.signal?.throwIfAborted();
      }
      return storage(input, init);
    };
  return { release: () => release(), wrapFetch };
}

/** Counts Kiwi's EndDownload calls, and fails the first ones with `errors`. */
function reports(...errors: Error[]) {
  const sent: boolean[] = [];
  const intercept: Interceptor = (next) => (req) => {
    if (!req.stream && req.method.name === 'EndDownload') {
      sent.push((req.message as { completed?: boolean }).completed === true);
      const err = errors.shift();
      if (err !== undefined) {
        return Promise.reject(err);
      }
    }
    return next(req);
  };
  return { sent, intercept };
}

describe('the sender sees a download', () => {
  test('under way, then done: logged on both sides only once it has all of it', async () => {
    const storage = held();
    const s = await joined({ wrapFetch: storage.wrapFetch });
    const itemId = await s.send(s.owner, s.joiner, report);
    expect(s.reader(s.owner, itemId)?.downloadingSince).toBeUndefined();

    const download = s.joiner.download(itemId, MEMORY);
    await until(s.world.clock, () =>
      expect(s.reader(s.owner, itemId)?.downloadingSince).toBeDefined(),
    );
    expect(s.reader(s.owner, itemId)?.downloadedAt).toBeUndefined();
    expect([s.log(s.owner), s.log(s.joiner)]).toEqual([[], []]);

    storage.release();
    await settle(s.world.clock, download);
    const line = [{ who: s.memberId, itemId }];
    await until(s.world.clock, () => expect(s.log(s.owner)).toEqual(line));
    expect(s.log(s.joiner)).toEqual(line);
    expect(s.reader(s.owner, itemId)?.downloadedAt).toBeDefined();
    expect(s.reader(s.owner, itemId)?.downloadingSince).toBeUndefined();
  });

  test('that failed: not under way any more, and never downloaded', async () => {
    const broken = { on: true };
    const calls = reports();
    const s = await joined({
      intercept: calls.intercept,
      wrapFetch: (storage) => async (input, init) =>
        init?.method !== 'PUT' && broken.on
          ? new Response(null, { status: 500 })
          : storage(input, init),
    });
    const itemId = await s.send(s.owner, s.joiner, report);
    await expect(
      settle(s.world.clock, s.joiner.download(itemId, MEMORY)),
    ).rejects.toThrow();
    await until(s.world.clock, () => expect(calls.sent).toEqual([false]));
    await until(s.world.clock, () =>
      expect(s.reader(s.owner, itemId)?.downloadingSince).toBeUndefined(),
    );
    expect(s.reader(s.owner, itemId)?.downloadedAt).toBeUndefined();
    expect([s.log(s.owner), s.log(s.joiner)]).toEqual([[], []]);

    // The next try counts.
    broken.on = false;
    await settle(s.world.clock, s.joiner.download(itemId, MEMORY));
    await until(s.world.clock, () => expect(s.log(s.owner)).toHaveLength(1));
  });

  test('that was cancelled: the same', async () => {
    const storage = held();
    const calls = reports();
    const s = await joined({ ...storage, intercept: calls.intercept });
    const itemId = await s.send(s.owner, s.joiner, report);
    const cancel = new AbortController();
    const download = s.joiner.download(itemId, {
      ...MEMORY,
      signal: cancel.signal,
    });
    download.catch(() => {});
    await until(s.world.clock, () =>
      expect(s.reader(s.owner, itemId)?.downloadingSince).toBeDefined(),
    );
    cancel.abort(new Error('Cancelled.'));
    storage.release();
    await expect(download).rejects.toThrow('Cancelled.');
    await until(s.world.clock, () =>
      expect(s.reader(s.owner, itemId)?.downloadingSince).toBeUndefined(),
    );
    expect(calls.sent).toEqual([false]);
    expect([s.log(s.owner), s.log(s.joiner)]).toEqual([[], []]);
  });

  test('of a secret when it is revealed, and of a text when it is copied, once each', async () => {
    const calls = reports();
    const s = await joined({ intercept: calls.intercept });
    const secret = await s.send(s.owner, s.joiner, {
      kind: 'secret',
      text: 'hunter2',
    });
    const text = await s.send(s.owner, s.joiner, { kind: 'text', text: 'hi' });
    for (let i = 0; i < 2; i++) {
      await settle(s.world.clock, s.joiner.revealSecret(secret));
      await settle(s.world.clock, s.joiner.download(text, MEMORY));
    }
    const lines = [
      { who: s.memberId, itemId: secret },
      { who: s.memberId, itemId: text },
    ];
    await until(s.world.clock, () => expect(s.log(s.owner)).toEqual(lines));
    expect(s.log(s.joiner)).toEqual(lines);
    expect(calls.sent).toEqual([true, true]);
  });

  test('by the owner of what a member sent: a line for each, with no member', async () => {
    const s = await joined();
    const itemId = await s.send(s.joiner, s.owner, report);
    await settle(s.world.clock, s.owner.download(itemId, MEMORY));
    const line = [{ who: undefined, itemId }];
    await until(s.world.clock, () => expect(s.log(s.joiner)).toEqual(line));
    expect(s.log(s.owner)).toEqual(line);
  });
});

describe('a report that does not get through', () => {
  test('dropped with the connection: goes again', async () => {
    const calls = reports(new TypeError('Failed to fetch'));
    const s = await joined({ intercept: calls.intercept });
    const itemId = await s.send(s.owner, s.joiner, report);
    await settle(s.world.clock, s.joiner.download(itemId, MEMORY));
    await until(s.world.clock, () => expect(s.log(s.owner)).toHaveLength(1));
    expect(calls.sent).toEqual([true, true]);
  });

  test('rate limited: goes again with the next snapshot, not before', async () => {
    const calls = reports(new ConnectError('Busy.', Code.ResourceExhausted));
    const s = await joined({ intercept: calls.intercept });
    const itemId = await s.send(s.owner, s.joiner, report);
    await settle(s.world.clock, s.joiner.download(itemId, MEMORY));
    await s.world.clock.advance(60_000);
    expect(calls.sent).toEqual([true]);
    expect(s.log(s.owner)).toEqual([]);
    // Its own line doesn't wait for the API.
    expect(s.log(s.joiner)).toHaveLength(1);
    await s.owner.extend(s.id);
    await until(s.world.clock, () => expect(s.log(s.owner)).toHaveLength(1));
    expect(calls.sent).toEqual([true, true]);
  });

  test('an API that does not know the call: the download is fine, and it is asked once', async () => {
    const calls = reports(
      new ConnectError('No such call.', Code.Unimplemented),
    );
    const s = await joined({ intercept: calls.intercept });
    const itemId = await s.send(s.owner, s.joiner, report);
    const blob = await settle(s.world.clock, s.joiner.download(itemId, MEMORY));
    expect(blob).toBeInstanceOf(Blob);
    await s.owner.extend(s.id);
    await s.world.clock.advance(60_000);
    expect(calls.sent).toEqual([true]);
  });
});
