import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import {
  Clipboard_State,
  Item_State,
  Member_Status,
  Member_Via,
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
import {
  CHECK_CODE,
  deviceIdOf,
  joinAndReveal,
  rowOf,
} from './testing/joining.js';
import type { Engine } from './types.js';

/*
 * Items past the happy path: the owner keeps how each entry came in, keys go
 * to members who join later, a member never sees another member's items,
 * secrets and keys go when the clipboard closes or the tab leaves, item lines
 * reach the log once, a stream drop rebuilds the list without duplicates, and
 * a lost CreateItem response is never retried.
 */

const SECOND = 1000;

async function open(
  world: TestWorld,
  name: string,
  intercept?: Interceptor,
): Promise<Engine> {
  const engine = await world.device({ name, intercept });
  await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));
  return engine;
}

/** `joiner` joins `owner`'s clipboard with the code; the owner approves. */
async function join(owner: Engine, joiner: Engine, id: string) {
  await joinAndReveal(joiner, id, clipboardOf(owner, id).clipboard.code);
  await vi.waitFor(() =>
    expect(rowOf(owner, id, joiner).checkCode).toMatch(CHECK_CODE),
  );
  const memberId = rowOf(owner, id, joiner).member.id;
  await owner.approve(id, memberId);
  await vi.waitFor(() =>
    expect(clipboardOf(joiner, id).join?.phase).toBe('joined'),
  );
  return memberId;
}

async function joined() {
  const world = createTestWorld();
  const owner = await open(world, 'Mango');
  const joiner = await open(world, 'Kiwi');
  const id = await owner.startClipboard([]);
  const memberId = await join(owner, joiner, id);
  return { world, owner, joiner, id, memberId };
}

const logOf = (engine: Engine, id: string, kind: string) =>
  clipboardOf(engine, id).log.filter((e) => e.kind === kind);

describe('how each entry came in is kept from the answer on', () => {
  test('a code join the server turns into an accepted invite is never let in, and gets no key', async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango');
    const joiner = await open(world, 'Kiwi');
    const id = await owner.startClipboard([]);
    await joinAndReveal(joiner, id, clipboardOf(owner, id).clipboard.code);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, joiner).checkCode).toMatch(CHECK_CODE),
    );
    const memberId = rowOf(owner, id, joiner).member.id;

    world.server.debug.patchMember(id, memberId, {
      via: Member_Via.INVITE,
      status: Member_Status.JOINED,
    });
    await vi.waitFor(() =>
      expect(rowOf(owner, id, joiner).member.status).toBe(Member_Status.JOINED),
    );
    expect(rowOf(owner, id, joiner)).toMatchObject({
      awaitingLetIn: false,
      warning: 'not-approved',
    });
    await expect(owner.letIn(id, memberId)).rejects.toMatchObject({
      reason: 'not-waiting',
    });

    await owner.addItems(id, [{ kind: 'text', text: 'not for you' }]);
    const sent = lastMine(owner, id);
    await until(world.clock, () =>
      expect(itemOf(owner, id, sent.item.id)?.item.state).toBe(
        Item_State.READY,
      ),
    );
    await world.clock.advance(5 * SECOND);
    expect(itemOf(owner, id, sent.item.id)?.item.readers).toEqual([]);
    expect(world.server.debug.calls('AddItemKeys')).toBe(0);
  });

  test('an invite the server shows as a code join is never approved, and is still let in', async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango');
    const kiwi = await open(world, 'Kiwi');
    const id = await owner.startClipboard([]);
    await owner.invite(deviceIdOf(kiwi), id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.phase).toBe('revealed'),
    );
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).checkCode).toMatch(CHECK_CODE),
    );
    const memberId = rowOf(owner, id, kiwi).member.id;

    world.server.debug.patchMember(id, memberId, { via: Member_Via.CODE });
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).member.via).toBe(Member_Via.CODE),
    );
    await expect(owner.approve(id, memberId)).rejects.toMatchObject({
      reason: 'not-waiting',
    });
    expect(world.server.debug.calls('AcceptJoin')).toBe(0);

    // The invited tab accepts; then the server shows a code join again.
    world.server.debug.patchMember(id, memberId, { via: Member_Via.INVITE });
    await kiwi.acceptInvite(id);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).awaitingLetIn).toBe(true),
    );
    world.server.debug.patchMember(id, memberId, { via: Member_Via.CODE });
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).member.via).toBe(Member_Via.CODE),
    );
    expect(rowOf(owner, id, kiwi).awaitingLetIn).toBe(true);
    await owner.letIn(id, memberId);
    expect(rowOf(owner, id, kiwi).warning).toBe(undefined);

    await owner.addItems(id, [{ kind: 'text', text: 'for Kiwi' }]);
    const sent = lastMine(owner, id);
    await until(world.clock, () =>
      expect(itemOf(kiwi, id, sent.item.id)?.readable).toBe(true),
    );
  });
});

describe('keys for members', () => {
  test('a member that joins later gets every item by AddItemKeys, an upload still running included', async () => {
    const world = createTestWorld({ storageDelayMs: 2 * SECOND });
    const owner = await open(world, 'Mango');
    const joiner = await open(world, 'Kiwi');
    const id = await owner.startClipboard([{ kind: 'text', text: 'before' }]);
    const ready = lastMine(owner, id);
    await until(world.clock, () =>
      expect(itemOf(owner, id, ready.item.id)?.item.state).toBe(
        Item_State.READY,
      ),
    );
    await owner.addItems(id, [
      { kind: 'file', file: new File([sample(600 * KB)], 'slow.bin') },
    ]);
    const running = lastMine(owner, id);

    const memberId = await join(owner, joiner, id);
    await vi.waitFor(() =>
      expect(world.server.debug.calls('AddItemKeys')).toBe(1),
    );
    await vi.waitFor(() =>
      expect(itemOf(joiner, id, running.item.id)).toMatchObject({
        readable: true,
        header: { fileName: 'slow.bin' },
        item: { state: Item_State.UPLOADING },
      }),
    );
    expect(itemOf(joiner, id, ready.item.id)).toMatchObject({
      readable: true,
      header: { textPreview: 'before' },
    });
    await until(world.clock, () =>
      expect(itemOf(joiner, id, running.item.id)?.item.state).toBe(
        Item_State.READY,
      ),
    );
    expect(
      itemsOf(owner, id).map((i) => i.item.readers.map((r) => r.memberId)),
    ).toEqual([[memberId], [memberId]]);
    expect(world.server.debug.calls('AddItemKeys')).toBe(1);
  });

  test('a member never learns that another member has sent anything', async () => {
    const { world, owner, joiner, id, memberId } = await joined();
    const plum = await open(world, 'Plum');
    await join(owner, plum, id);
    await joiner.addItems(id, [{ kind: 'text', text: 'from Kiwi' }]);
    const back = lastMine(joiner, id);
    await owner.addItems(id, [{ kind: 'text', text: 'to both' }]);
    const both = lastMine(owner, id);
    const ready = { readable: true, item: { state: Item_State.READY } };
    await until(world.clock, () => {
      expect(itemOf(owner, id, back.item.id)).toMatchObject(ready);
      expect(itemOf(plum, id, both.item.id)).toMatchObject(ready);
    });
    expect(itemOf(owner, id, back.item.id)?.item.memberId).toBe(memberId);
    expect(itemsOf(plum, id).map((i) => i.item.id)).toEqual([both.item.id]);
    expect(logOf(plum, id, 'sent').map((e) => e.itemId)).toEqual([
      both.item.id,
    ]);
  });
});

describe('secrets and keys go with the clipboard', () => {
  async function revealed() {
    const s = await joined();
    await s.owner.addItems(s.id, [
      { kind: 'secret', text: 'hunter2' },
      { kind: 'text', text: 'hello' },
    ]);
    const [secret, text] = itemsOf(s.owner, s.id).map((i) => i.item.id);
    await until(s.world.clock, () => {
      expect(itemOf(s.joiner, s.id, secret!)?.item.state).toBe(
        Item_State.READY,
      );
      expect(itemOf(s.joiner, s.id, text!)?.readable).toBe(true);
    });
    await settle(s.world.clock, s.joiner.revealSecret(secret!));
    return { ...s, secret: secret!, text: text! };
  }

  test('a clipboard that closes keeps its items, without secrets or keys', async () => {
    const { world, owner, joiner, id, secret, text } = await revealed();
    expect(itemOf(joiner, id, secret)?.secret).toBe('hunter2');
    await owner.close(id);
    await vi.waitFor(() =>
      expect(clipboardOf(joiner, id).clipboard.state).toBe(
        Clipboard_State.CLOSED,
      ),
    );
    for (const engine of [owner, joiner]) {
      const items = itemsOf(engine, id);
      expect(items.map((i) => i.item.id)).toEqual([secret, text]);
      for (const i of items) {
        expect(i.readable).toBe(false);
        expect(i.secret).toBe(undefined);
      }
    }
    const urls = world.server.debug.calls('GetDownloadUrl');
    await expect(joiner.revealSecret(secret)).rejects.toThrow();
    await expect(joiner.download(text, { kind: 'memory' })).rejects.toThrow();
    expect(world.server.debug.calls('GetDownloadUrl')).toBe(urls);
  });

  test('a tab that leaves forgets its items, their keys and secrets', async () => {
    const { world, joiner, id, secret, text } = await revealed();
    await joiner.leave(id);
    expect(joiner.getState().clipboards).toEqual([]);
    const urls = world.server.debug.calls('GetDownloadUrl');
    await expect(joiner.revealSecret(secret)).rejects.toThrow();
    await expect(joiner.download(text, { kind: 'memory' })).rejects.toThrow();
    expect(world.server.debug.calls('GetDownloadUrl')).toBe(urls);
  });

  test('a download under way when the clipboard closes is aborted, and its writable sink with it', async () => {
    const { world, owner, joiner, id } = await joined();
    // Big enough that the download is still running when the close lands.
    await owner.addItems(id, [
      { kind: 'file', file: new File([sample(2000 * KB)], 'report.pdf') },
    ]);
    const sent = lastMine(owner, id);
    await until(world.clock, () =>
      expect(itemOf(joiner, id, sent.item.id)).toMatchObject({
        readable: true,
        item: { state: Item_State.READY },
      }),
    );
    let aborted = false;
    const sink = new WritableStream<Uint8Array>({
      abort() {
        aborted = true;
      },
    });
    const download = joiner.download(sent.item.id, {
      kind: 'writable',
      stream: sink,
    });
    const outcome = download.then(
      () => 'resolved',
      () => 'rejected',
    );
    await until(world.clock, () =>
      expect(
        itemOf(joiner, id, sent.item.id)?.download?.received,
      ).toBeGreaterThan(0),
    );
    await owner.close(id);
    expect(await settle(world.clock, outcome)).toBe('rejected');
    expect(aborted).toBe(true);
    expect(itemOf(joiner, id, sent.item.id)?.download).toBe(undefined);
  });
});

describe('the log and reconnecting', () => {
  test('item lines reach the log once: sent, and a download on both sides', async () => {
    const { world, owner, joiner, id, memberId } = await joined();
    await owner.addItems(id, [{ kind: 'text', text: 'hello' }]);
    const sent = lastMine(owner, id);
    await until(world.clock, () => {
      expect(itemOf(joiner, id, sent.item.id)).toMatchObject({
        readable: true,
        item: { state: Item_State.READY },
      });
      expect(itemOf(owner, id, sent.item.id)?.item.state).toBe(
        Item_State.READY,
      );
    });
    expect(logOf(owner, id, 'sent')).toEqual([
      expect.objectContaining({ itemId: sent.item.id }),
    ]);
    expect(logOf(owner, id, 'sent')[0]?.memberId).toBe(undefined);
    expect(logOf(joiner, id, 'sent')).toEqual([
      expect.objectContaining({ itemId: sent.item.id }),
    ]);

    for (let i = 0; i < 2; i++) {
      await settle(
        world.clock,
        joiner.download(sent.item.id, { kind: 'memory' }),
      );
    }
    const downloaded = expect.objectContaining({
      itemId: sent.item.id,
      memberId,
    });
    await until(world.clock, () =>
      expect(logOf(owner, id, 'downloaded')).toEqual([downloaded]),
    );
    expect(logOf(joiner, id, 'downloaded')).toEqual([downloaded]);
  });

  test('a stream drop rebuilds the items, with no duplicate items or log lines', async () => {
    const { world, owner, joiner, id } = await joined();
    await owner.addItems(id, [
      { kind: 'text', text: 'a' },
      { kind: 'secret', text: 's' },
    ]);
    const ids = itemsOf(owner, id).map((i) => i.item.id);
    await until(world.clock, () =>
      expect(
        itemsOf(joiner, id).filter(
          (i) => i.readable && i.item.state === Item_State.READY,
        ),
      ).toHaveLength(2),
    );
    await settle(world.clock, joiner.revealSecret(ids[1]!));
    const urls = world.server.debug.calls('GetDownloadUrl');

    const [stream] = world.server.debug.streams(deviceIdOf(joiner));
    world.server.debug.dropStream(stream!.id);
    await until(world.clock, () =>
      expect(
        world.server.debug.streams(deviceIdOf(joiner))[0]?.previousStreamId,
      ).toBe(stream!.id),
    );
    await until(world.clock, () => {
      expect(itemsOf(joiner, id).map((i) => i.item.id)).toEqual(ids);
      expect(itemsOf(joiner, id).every((i) => i.readable)).toBe(true);
    });
    expect(itemOf(joiner, id, ids[1]!)?.secret).toBe('s');
    expect(await joiner.revealSecret(ids[1]!)).toBe('s');
    expect(world.server.debug.calls('GetDownloadUrl')).toBe(urls);
    expect(logOf(joiner, id, 'sent')).toHaveLength(2);

    // The owner's stream drops mid-upload: the upload carries on.
    const bytes = sample(600 * KB);
    await owner.addItems(id, [{ kind: 'file', file: new File([bytes], 'f') }]);
    const up = lastMine(owner, id);
    const [ownerStream] = world.server.debug.streams(deviceIdOf(owner));
    world.server.debug.dropStream(ownerStream!.id);
    await until(world.clock, () =>
      expect(itemOf(joiner, id, up.item.id)).toMatchObject({
        readable: true,
        item: { state: Item_State.READY },
      }),
    );
    const blob = await settle(
      world.clock,
      joiner.download(up.item.id, { kind: 'memory' }),
    );
    expect(await digest(blob as Blob)).toBe(await digest(bytes));
    await until(world.clock, () => {
      const list = itemsOf(owner, id);
      expect(list.map((i) => i.item.id)).toEqual([...ids, up.item.id]);
      expect(list.map((i) => i.item.state)).toEqual([
        Item_State.READY,
        Item_State.READY,
        Item_State.READY,
      ]);
    });
    expect(logOf(owner, id, 'sent')).toHaveLength(3);
    expect(logOf(joiner, id, 'sent')).toHaveLength(3);
    expect(world.server.debug.calls('CreateItem')).toBe(3);
  });
});

describe('a lost CreateItem response', () => {
  /** Lets the first CreateItem through, then loses its response. */
  function loseFirstResponse(): Interceptor {
    let lost = false;
    return (next) => async (req) => {
      const res = await next(req);
      if (req.method.name === 'CreateItem' && !lost) {
        lost = true;
        throw new ConnectError('The response was lost.', Code.Unavailable);
      }
      return res;
    };
  }

  test('the item it made is found on the stream and cancelled, never made again', async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango', loseFirstResponse());
    const id = await owner.startClipboard([{ kind: 'text', text: 'lost' }]);
    await until(world.clock, () => {
      expect(itemsOf(owner, id)).toHaveLength(1);
      expect(itemsOf(owner, id)[0]).toMatchObject({
        mine: true,
        readable: false,
        upload: { failed: 'network' },
        item: { state: Item_State.CANCELLED },
      });
    });
    expect(world.server.debug.calls('CreateItem')).toBe(1);
    expect(world.server.debug.calls('CancelItem')).toBe(1);
  });

  test('its header is looked for during a 3-minute presence TTL from Limits', async () => {
    const world = createTestWorld({ presenceTtlMs: 3 * 60 * SECOND });
    const owner = await open(world, 'Mango', loseFirstResponse());
    const id = await owner.startClipboard([]);
    world.server.debug.holdEvents(true);
    await owner.addItems(id, [{ kind: 'text', text: 'lost' }]);
    expect(itemsOf(owner, id)[0]?.upload?.failed).toBe('network');
    // Its event comes two minutes later: still inside the window.
    await world.clock.advance(2 * 60 * SECOND);
    world.server.debug.holdEvents(false);
    await until(world.clock, () => {
      expect(itemsOf(owner, id)).toHaveLength(1);
      expect(itemsOf(owner, id)[0]?.item.state).toBe(Item_State.CANCELLED);
    });
    expect(world.server.debug.calls('CreateItem')).toBe(1);
    expect(world.server.debug.calls('CancelItem')).toBe(1);
  });

  test('also when its event comes only after the call failed', async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango', loseFirstResponse());
    const id = await owner.startClipboard([]);
    world.server.debug.holdEvents(true);
    await owner.addItems(id, [{ kind: 'text', text: 'lost' }]);
    expect(itemsOf(owner, id)).toHaveLength(1);
    expect(itemsOf(owner, id)[0]?.upload?.failed).toBe('network');
    world.server.debug.holdEvents(false);
    await until(world.clock, () => {
      expect(itemsOf(owner, id)).toHaveLength(1);
      expect(itemsOf(owner, id)[0]?.item.state).toBe(Item_State.CANCELLED);
    });
    expect(world.server.debug.calls('CreateItem')).toBe(1);
  });
});
