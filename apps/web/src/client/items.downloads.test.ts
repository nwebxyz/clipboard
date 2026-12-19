import { Code, ConnectError } from '@connectrpc/connect';
import { Item_State } from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import {
  createTestWorld,
  type DeviceOptions,
  type TestWorld,
} from '../mock/testing/world';
import { isRateLimited } from './rateLimit';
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
import { CHECK_CODE, joinAndReveal, rowOf } from './testing/joining';
import type { Engine } from './types';

/*
 * A download whose connection drops starts again from the first byte with a
 * fresh URL (docs/items.md, "Downloading": the web app doesn't resume), after
 * the back-off, uncounted. What the dropped try got is thrown away. An error
 * answer ends it, a rate-limited one too (the person tries again), and so
 * does the user's cancel.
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

/** What the reader's storage GETs saw. */
interface Gets {
  count: number;
  ranges: (string | null)[];
}

/**
 * Between the reader and storage: the first `drops` GETs of the item lose
 * their connection, the first one after `after` bytes of its body (0: before
 * any answer).
 */
function dropping(gets: Gets, drops: number, after: number) {
  return (storage: typeof fetch): typeof fetch =>
    async (input, init) => {
      if (init?.method === 'PUT') {
        return storage(input, init);
      }
      gets.count++;
      gets.ranges.push(new Headers(init?.headers).get('range'));
      if (gets.count > drops) {
        return storage(input, init);
      }
      if (after === 0) {
        throw new TypeError('Failed to fetch');
      }
      const res = await storage(input, init);
      const reader = res.body!.getReader();
      let sent = 0;
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          const { done, value } = await reader.read();
          if (done || sent + value.length > after) {
            // The connection goes mid-body.
            controller.error(new TypeError('network error'));
            return;
          }
          sent += value.length;
          controller.enqueue(value);
        },
      });
      return new Response(body, { status: res.status, headers: res.headers });
    };
}

/** Mango owns a clipboard Kiwi joined, and sent it a file Kiwi can read. */
async function sentToKiwi(kiwi: Omit<DeviceOptions, 'name'>) {
  const world = createTestWorld();
  const owner = await open(world, 'Mango');
  const joiner = await open(world, 'Kiwi', kiwi);
  const id = await owner.startClipboard([]);
  await joinAndReveal(joiner, id, clipboardOf(owner, id).clipboard.code);
  await vi.waitFor(() =>
    expect(rowOf(owner, id, joiner).checkCode).toMatch(CHECK_CODE),
  );
  await owner.approve(id, rowOf(owner, id, joiner).member.id);
  await vi.waitFor(() =>
    expect(clipboardOf(joiner, id).join?.phase).toBe('joined'),
  );
  const bytes = sample(600 * KB);
  await owner.addItems(id, [
    { kind: 'file', file: new File([bytes], 'report.pdf') },
  ]);
  const itemId = lastMine(owner, id).item.id;
  await until(world.clock, () =>
    expect(itemOf(joiner, id, itemId)).toMatchObject({
      readable: true,
      item: { state: Item_State.READY },
    }),
  );
  return { world, joiner, id, itemId, bytes };
}

/** A writable sink that records each file it opened. */
function recordingSink() {
  const files: { chunks: Uint8Array[]; closed: boolean; aborted: boolean }[] =
    [];
  const open = async () => {
    const file = {
      chunks: [] as Uint8Array[],
      closed: false,
      aborted: false,
    };
    files.push(file);
    return new WritableStream<Uint8Array>({
      write(chunk) {
        file.chunks.push(new Uint8Array(chunk));
      },
      close() {
        file.closed = true;
      },
      abort() {
        file.aborted = true;
      },
    });
  };
  return { files, sink: { kind: 'writable' as const, open } };
}

describe('a download whose connection drops', () => {
  test('starts again from the first byte with a fresh URL, and gives the whole content', async () => {
    const gets: Gets = { count: 0, ranges: [] };
    const { world, joiner, itemId, bytes } = await sentToKiwi({
      wrapFetch: dropping(gets, 1, 300 * KB),
    });
    const urls = world.server.debug.calls('GetDownloadUrl');
    const blob = await settle(
      world.clock,
      joiner.download(itemId, { kind: 'memory' }),
    );
    expect(await digest(blob as Blob)).toBe(await digest(bytes));
    expect(world.server.debug.calls('GetDownloadUrl')).toBe(urls + 2);
    expect(gets.count).toBe(2);
    expect(gets.ranges).toEqual([null, null]);
  });

  test('to disk: the file it opened is aborted, and a new one gets the whole content', async () => {
    const gets: Gets = { count: 0, ranges: [] };
    const { world, joiner, itemId, bytes } = await sentToKiwi({
      wrapFetch: dropping(gets, 1, 300 * KB),
    });
    const { files, sink } = recordingSink();
    await settle(world.clock, joiner.download(itemId, sink));
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({ aborted: true, closed: false });
    expect(files[1]).toMatchObject({ aborted: false, closed: true });
    expect(await digest(new Blob(files[1]!.chunks as BlobPart[]))).toBe(
      await digest(bytes),
    );
  });

  test('goes on through drops in a row, uncounted', async () => {
    const gets: Gets = { count: 0, ranges: [] };
    const { world, joiner, itemId, bytes } = await sentToKiwi({
      wrapFetch: dropping(gets, 6, 0),
    });
    const download = joiner.download(itemId, { kind: 'memory' });
    // Past every back-off step at once, rather than a look at a time.
    await world.clock.advance(2 * 60 * SECOND);
    const blob = await settle(world.clock, download);
    expect(await digest(blob as Blob)).toBe(await digest(bytes));
    expect(gets.count).toBe(7);
  });

  test('a cancel while it waits to start again stops it', async () => {
    const gets: Gets = { count: 0, ranges: [] };
    const { world, joiner, id, itemId } = await sentToKiwi({
      wrapFetch: dropping(gets, 1, 0),
    });
    const urls = world.server.debug.calls('GetDownloadUrl');
    const cancel = new AbortController();
    const download = joiner.download(itemId, {
      kind: 'memory',
      signal: cancel.signal,
    });
    await vi.waitFor(() => expect(gets.count).toBe(1));
    const outcome = download.then(
      () => 'finished',
      (err: unknown) => err,
    );
    cancel.abort(new Error('Cancelled.'));
    await world.clock.advance(60 * SECOND);
    expect(await outcome).toMatchObject({ message: 'Cancelled.' });
    expect(gets.count).toBe(1);
    expect(world.server.debug.calls('GetDownloadUrl')).toBe(urls + 1);
    expect(itemOf(joiner, id, itemId)?.download).toBe(undefined);
  });

  test('rate limited (a bare resource_exhausted): it ends at once, says so, and nothing goes again by itself', async () => {
    const armed = { on: false, tries: 0 };
    const { world, joiner, id, itemId } = await sentToKiwi({
      intercept: (next) => (req) => {
        if (!armed.on || req.method.name !== 'GetDownloadUrl') {
          return next(req);
        }
        armed.tries++;
        return Promise.reject(
          new ConnectError('Too many downloads.', Code.ResourceExhausted),
        );
      },
    });

    armed.on = true;
    const err = await settle(
      world.clock,
      joiner.download(itemId, { kind: 'memory' }),
    ).catch((e: unknown) => e);
    // The card says it's busy; the person tries again.
    expect(isRateLimited(err)).toBe(true);
    expect(itemOf(joiner, id, itemId)?.download).toBe(undefined);
    await world.clock.advance(60 * SECOND);
    expect(armed.tries).toBe(1);

    armed.on = false;
    const blob = await settle(
      world.clock,
      joiner.download(itemId, { kind: 'memory' }),
    );
    expect(blob).toBeInstanceOf(Blob);
  });

  test('an error answer from storage ends it, as before', async () => {
    const { world, joiner, itemId } = await sentToKiwi({
      wrapFetch:
        (storage: typeof fetch): typeof fetch =>
        async (input, init) =>
          init?.method === 'PUT'
            ? storage(input, init)
            : new Response(null, { status: 500 }),
    });
    const urls = world.server.debug.calls('GetDownloadUrl');
    await expect(
      settle(world.clock, joiner.download(itemId, { kind: 'memory' })),
    ).rejects.toThrow('Storage refused the download.');
    expect(world.server.debug.calls('GetDownloadUrl')).toBe(urls + 1);
  });
});
