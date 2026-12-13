import {
  Clipboard_CloseReason,
  Clipboard_State,
  Item_State,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import { createTestWorld, type TestWorld } from '../mock/testing/world.js';
import { clipboardOf } from './testing/engine.js';
import {
  digest,
  itemOf,
  itemsOf,
  KB,
  lastMine,
  sample,
  settle,
  until,
} from './testing/items.js';
import { CHECK_CODE, joinAndReveal, rowOf } from './testing/joining.js';
import type { ClosedClipboard, DownloadSink, Engine } from './types.js';

/*
 * When a clipboard closes or an item is deleted (docs/items.md, "Downloading"
 * and "An item"; docs/transfer-protocol.md, "When a clipboard closes"): a
 * download already running finishes with the key it needs, then the key
 * goes, and nothing new starts. A closed clipboard leaves the state with
 * every item and decrypted header, once its downloads end, and the UI is told
 * that it closed and why. Leaving still ends a running download.
 */

async function open(world: TestWorld, name: string): Promise<Engine> {
  const engine = await world.device({ name });
  await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));
  return engine;
}

/** Mango owns a clipboard and Kiwi joined it with the code. */
async function joined() {
  const world = createTestWorld();
  const owner = await open(world, 'Mango');
  const joiner = await open(world, 'Kiwi');
  const id = await owner.startClipboard([]);
  await joinAndReveal(joiner, id, clipboardOf(owner, id).clipboard.code);
  await vi.waitFor(() =>
    expect(rowOf(owner, id, joiner).checkCode).toMatch(CHECK_CODE),
  );
  await owner.approve(id, rowOf(owner, id, joiner).member.id);
  await vi.waitFor(() =>
    expect(clipboardOf(joiner, id).join?.phase).toBe('joined'),
  );
  return { world, owner, joiner, id };
}

type Scene = Awaited<ReturnType<typeof joined>>;

/** The owner sends a file big enough to download over several clock steps. */
async function sentFile(s: Scene) {
  const bytes = sample(2000 * KB);
  await s.owner.addItems(s.id, [
    { kind: 'file', file: new File([bytes], 'report.pdf') },
  ]);
  const itemId = lastMine(s.owner, s.id).item.id;
  await until(s.world.clock, () =>
    expect(itemOf(s.joiner, s.id, itemId)).toMatchObject({
      readable: true,
      item: { state: Item_State.READY },
    }),
  );
  return { bytes, itemId };
}

/** Starts the joiner's download and waits until its bytes are coming in. */
async function downloading(
  s: Scene,
  itemId: string,
  sink: DownloadSink = { kind: 'memory' },
) {
  const download = s.joiner.download(itemId, sink);
  // Settled or not, a test reads its outcome later.
  download.catch(() => undefined);
  await until(s.world.clock, () =>
    expect(itemOf(s.joiner, s.id, itemId)?.download?.received).toBeGreaterThan(
      0,
    ),
  );
  return { download };
}

/** A writable sink that records whether it was closed or aborted. */
function recordingSink() {
  const got = {
    chunks: [] as Uint8Array<ArrayBuffer>[],
    closed: false,
    aborted: false,
  };
  const stream = new WritableStream<Uint8Array>({
    write(chunk) {
      got.chunks.push(new Uint8Array(chunk));
    },
    close() {
      got.closed = true;
    },
    abort() {
      got.aborted = true;
    },
  });
  return {
    got,
    sink: { kind: 'writable' as const, open: async () => stream },
  };
}

/** The state as text, so a test can say no plaintext is left in it. */
const stateText = (engine: Engine) =>
  JSON.stringify(engine.getState(), (_, v: unknown) =>
    typeof v === 'bigint' ? v.toString() : v,
  );

/** What the engine tells the UI about clipboards that closed. */
function closedOf(engine: Engine): ClosedClipboard[] {
  const seen: ClosedClipboard[] = [];
  engine.onClosed((c) => seen.push(c));
  return seen;
}

describe('a closed clipboard is dropped', () => {
  test('no items or headers stay in the state, and the UI learns that it closed and why', async () => {
    const { world, owner, joiner, id } = await joined();
    const closed = { owner: closedOf(owner), joiner: closedOf(joiner) };
    await owner.addItems(id, [
      {
        kind: 'file',
        file: new File([sample(10 * KB)], 'tax-return-2026.pdf'),
      },
      { kind: 'text', text: 'the door code is 4711' },
      { kind: 'secret', text: 'hunter2' },
    ]);
    await joiner.addItems(id, [{ kind: 'text', text: 'got it, thanks' }]);
    const ids = itemsOf(owner, id).map((i) => i.item.id);
    await until(world.clock, () => {
      expect(
        itemsOf(joiner, id).filter(
          (i) => !i.mine && i.readable && i.item.state === Item_State.READY,
        ),
      ).toHaveLength(3);
      expect(
        itemsOf(owner, id).filter((i) => !i.mine && i.readable),
      ).toHaveLength(1);
    });
    await settle(world.clock, joiner.revealSecret(ids[2]!));
    expect(stateText(joiner)).toContain('tax-return-2026.pdf');
    expect(stateText(owner)).toContain('got it, thanks');

    await owner.close(id);
    await until(world.clock, () => {
      expect(owner.getState().clipboards).toEqual([]);
      expect(joiner.getState().clipboards).toEqual([]);
    });
    for (const engine of [owner, joiner]) {
      const text = stateText(engine);
      for (const plain of ['tax-return', 'door code', 'hunter2', 'got it']) {
        expect(text).not.toContain(plain);
      }
    }
    const why = { id, reason: Clipboard_CloseReason.BY_OWNER };
    expect(closed.owner).toEqual([why]);
    expect(closed.joiner).toEqual([why]);

    const urls = world.server.debug.calls('GetDownloadUrl');
    await expect(
      joiner.download(ids[0]!, { kind: 'memory' }),
    ).rejects.toThrow();
    await expect(joiner.revealSecret(ids[2]!)).rejects.toThrow();
    expect(world.server.debug.calls('GetDownloadUrl')).toBe(urls);
  });

  test('a download running when it closes finishes, and only then does the clipboard go', async () => {
    const s = await joined();
    const { world, owner, joiner, id } = s;
    const { bytes, itemId } = await sentFile(s);
    const closed = closedOf(joiner);
    const { download } = await downloading(s, itemId);

    await owner.close(id);
    await vi.waitFor(() =>
      expect(clipboardOf(joiner, id).clipboard.state).toBe(
        Clipboard_State.CLOSED,
      ),
    );
    // Still there while the download runs, with nothing new to start.
    expect(closed).toEqual([]);
    expect(itemOf(joiner, id, itemId)?.readable).toBe(false);
    const urls = world.server.debug.calls('GetDownloadUrl');
    await expect(joiner.download(itemId, { kind: 'memory' })).rejects.toThrow();
    expect(world.server.debug.calls('GetDownloadUrl')).toBe(urls);

    const blob = await settle(world.clock, download);
    expect(await digest(blob as Blob)).toBe(await digest(bytes));
    await vi.waitFor(() => expect(joiner.getState().clipboards).toEqual([]));
    expect(closed).toEqual([{ id, reason: Clipboard_CloseReason.BY_OWNER }]);
  });

  test('a download to disk running when it closes finishes, and its sink is closed, not aborted', async () => {
    const s = await joined();
    const { world, owner, joiner, id } = s;
    const { bytes, itemId } = await sentFile(s);
    const { got, sink } = recordingSink();
    const { download } = await downloading(s, itemId, sink);
    await owner.close(id);
    await settle(world.clock, download);
    expect(got).toMatchObject({ closed: true, aborted: false });
    expect(await digest(new Blob(got.chunks))).toBe(await digest(bytes));
    await vi.waitFor(() => expect(joiner.getState().clipboards).toEqual([]));
  });
});

describe('a deleted item', () => {
  test('a download running when it is deleted finishes; then its key is gone', async () => {
    const s = await joined();
    const { world, owner, joiner, id } = s;
    const { bytes, itemId } = await sentFile(s);
    const { download } = await downloading(s, itemId);

    await owner.deleteItem(itemId);
    await vi.waitFor(() =>
      expect(itemOf(joiner, id, itemId)?.item.state).toBe(Item_State.DELETED),
    );
    const blob = await settle(world.clock, download);
    expect(await digest(blob as Blob)).toBe(await digest(bytes));

    expect(itemOf(joiner, id, itemId)).toMatchObject({ readable: false });
    expect(itemOf(joiner, id, itemId)?.download).toBe(undefined);
    const urls = world.server.debug.calls('GetDownloadUrl');
    await expect(joiner.download(itemId, { kind: 'memory' })).rejects.toThrow();
    expect(world.server.debug.calls('GetDownloadUrl')).toBe(urls);
  });
});

describe('leaving', () => {
  test('ends a running download, and aborts its sink', async () => {
    const s = await joined();
    const { world, joiner, id } = s;
    const { itemId } = await sentFile(s);
    const { got, sink } = recordingSink();
    const { download } = await downloading(s, itemId, sink);
    await joiner.leave(id);
    const outcome = download.then(
      () => 'resolved',
      () => 'rejected',
    );
    expect(await settle(world.clock, outcome)).toBe('rejected');
    expect(got.aborted).toBe(true);
    expect(joiner.getState().clipboards).toEqual([]);
  });
});
