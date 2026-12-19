import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import { ITEM_REBUILD_WAIT, RECONNECT_BACKOFF } from '@clipboard/config';
import {
  Clipboard_State,
  ClipboardError_Reason,
  ClipboardErrorSchema,
  type Event,
  Item_State,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import {
  createTestWorld,
  reconnected,
  streamLasts,
  type TestWorld,
} from '../mock/testing/world';
import { clipboardOf } from './testing/engine';
import { itemOf, itemsOf, lastMine, until } from './testing/items';
import { CHECK_CODE, joinAndReveal, rowOf } from './testing/joining';
import type { ClosedClipboard, Engine } from './types';

/*
 * What the tab does with the API's answer that a clipboard or an item is
 * gone (docs/clipboards.md and docs/items.md, "Errors the client acts on"):
 * REASON_CLOSED drops the clipboard at once, as a closed snapshot would. A
 * bare not_found can't tell an unknown clipboard or item from an unknown
 * stream, so the tab reopens its stream, taking its clipboards over, and
 * drops only what the new stream shows gone. A bare failed_precondition
 * leaves the item to the stream.
 */

const closedError = () =>
  new ConnectError(
    'This clipboard has closed.',
    Code.FailedPrecondition,
    undefined,
    [
      {
        desc: ClipboardErrorSchema,
        value: { reason: ClipboardError_Reason.CLOSED },
      },
    ],
  );
const notFound = () => new ConnectError('Unknown.', Code.NotFound);

/** Answers the next call of `method` with `err()` once `armed.on`. */
function answerOnce(method: string, err: () => ConnectError) {
  const armed = { on: false };
  const intercept: Interceptor = (next) => (req) => {
    if (!armed.on || req.method.name !== method) {
      return next(req);
    }
    armed.on = false;
    return Promise.reject(err());
  };
  return { armed, intercept };
}

/** Hides closed snapshots from the device's streams while `hide.on`. */
function hideClosed() {
  const hide = { on: true };
  async function* filter(events: AsyncIterable<Event>) {
    for await (const e of events) {
      const closed =
        e.event.case === 'clipboard' &&
        e.event.value.state === Clipboard_State.CLOSED;
      if (hide.on && closed) {
        continue;
      }
      yield e;
    }
  }
  const intercept: Interceptor = (next) => async (req) => {
    const res = await next(req);
    if (!res.stream) {
      return res;
    }
    return { ...res, message: filter(res.message as AsyncIterable<Event>) };
  };
  return { hide, intercept };
}

/** Lets the promise chains under way settle: one real macrotask. */
const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function closedOf(engine: Engine): ClosedClipboard[] {
  const closed: ClosedClipboard[] = [];
  engine.onClosed((c) => closed.push(c));
  return closed;
}

/** The device's open stream. */
function streamOf(world: TestWorld, engine: Engine) {
  const [stream] = world.server.debug.streams(engine.getState().self.deviceId);
  if (stream === undefined) {
    throw new Error('no open stream');
  }
  return stream;
}

async function open(
  world: TestWorld,
  name: string,
  intercept?: Interceptor,
): Promise<Engine> {
  const engine = await world.device({ name, intercept });
  await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));
  return engine;
}

/** Mango owns a clipboard with a text; Kiwi joined and can read it. */
async function shared(o: { owner?: Interceptor; kiwi?: Interceptor } = {}) {
  const world = createTestWorld();
  const owner = await open(world, 'Mango', o.owner);
  const kiwi = await open(world, 'Kiwi', o.kiwi);
  const id = await owner.startClipboard([]);
  await joinAndReveal(kiwi, id, clipboardOf(owner, id).clipboard.code);
  await vi.waitFor(() =>
    expect(rowOf(owner, id, kiwi).checkCode).toMatch(CHECK_CODE),
  );
  await owner.approve(id, rowOf(owner, id, kiwi).member.id);
  await vi.waitFor(() =>
    expect(clipboardOf(kiwi, id).join?.phase).toBe('joined'),
  );
  await owner.addItems(id, [{ kind: 'text', text: 'Gate 12' }]);
  const itemId = lastMine(owner, id).item.id;
  await until(world.clock, () =>
    expect(itemOf(kiwi, id, itemId)).toMatchObject({
      readable: true,
      item: { state: Item_State.READY },
    }),
  );
  return { world, owner, kiwi, id, itemId };
}

const call = (engine: Engine, method: string, id: string) =>
  method === 'ExtendClipboard'
    ? engine.extend(id)
    : method === 'CreateClipboardCode'
      ? engine.newCode(id)
      : engine.close(id);

describe('the owner calls on a clipboard the API says is gone', () => {
  test.each([
    ['Extend', 'ExtendClipboard'],
    ['New code', 'CreateClipboardCode'],
  ])(
    '%s answered REASON_CLOSED: rejects, and the card goes at once as a closed snapshot would take it',
    async (_, method) => {
      const world = createTestWorld();
      const { armed, intercept } = answerOnce(method, closedError);
      const owner = await open(world, 'Mango', intercept);
      const id = await owner.startClipboard([]);
      const closed = closedOf(owner);

      armed.on = true;
      await expect(call(owner, method, id)).rejects.toThrow();
      expect(owner.getState().clipboards).toEqual([]);
      expect(closed.map((c) => c.id)).toEqual([id]);
    },
  );

  test('Close answered REASON_CLOSED: closed already, as asked; the card goes at once', async () => {
    const world = createTestWorld();
    const { armed, intercept } = answerOnce('CloseClipboard', closedError);
    const owner = await open(world, 'Mango', intercept);
    const id = await owner.startClipboard([]);
    const closed = closedOf(owner);
    // No closed snapshot comes meanwhile.
    world.server.debug.holdEvents(true);

    armed.on = true;
    await owner.close(id);
    expect(owner.getState().clipboards).toEqual([]);
    expect(closed.map((c) => c.id)).toEqual([id]);
  });

  test.each([
    ['Extend', 'ExtendClipboard'],
    ['New code', 'CreateClipboardCode'],
    ['Close', 'CloseClipboard'],
  ])(
    '%s answered a bare not_found: rejects, the stream is reopened once, and a clipboard it shows open stays',
    async (_, method) => {
      const world = createTestWorld();
      const { armed, intercept } = answerOnce(method, notFound);
      const owner = await open(world, 'Mango', intercept);
      const id = await owner.startClipboard([]);
      const closed = closedOf(owner);
      const old = streamOf(world, owner);
      const subscribes = world.server.debug.calls('Subscribe');

      armed.on = true;
      await expect(call(owner, method, id)).rejects.toThrow();
      // Taken over: the previous stream and the clipboards it holds.
      await reconnected(world, owner, old.id);
      expect(streamOf(world, owner).clipboardIds).toEqual([id]);
      expect(world.server.debug.calls('Subscribe')).toBe(subscribes + 1);
      expect(clipboardOf(owner, id).role).toBe('owner');
      expect(closed).toEqual([]);
      await owner.extend(id);
    },
  );

  test('a bare not_found for a clipboard that closed unseen: the reopened stream brings it closed, and it goes', async () => {
    const world = createTestWorld();
    const { hide, intercept: hiding } = hideClosed();
    const { armed, intercept: answering } = answerOnce(
      'ExtendClipboard',
      notFound,
    );
    const owner = await open(world, 'Mango', (next) => hiding(answering(next)));
    const id = await owner.startClipboard([]);
    const closed = closedOf(owner);
    // It closes, and the tab misses its closed snapshot.
    await owner.close(id);
    await settled();
    expect(clipboardOf(owner, id).role).toBe('owner');
    hide.on = false;

    armed.on = true;
    await expect(owner.extend(id)).rejects.toThrow();
    // The stream is younger than a heartbeat interval: it's reopened after
    // the back-off step.
    await until(world.clock, () =>
      expect(owner.getState().clipboards).toEqual([]),
    );
    expect(closed.map((c) => c.id)).toEqual([id]);
  });

  test('several bare not_founds on one stream reopen it once', async () => {
    const world = createTestWorld();
    const owner = await open(
      world,
      'Mango',
      (next) => (req) =>
        req.method.name === 'ExtendClipboard' ||
        req.method.name === 'CreateClipboardCode'
          ? Promise.reject(notFound())
          : next(req),
    );
    const id = await owner.startClipboard([]);
    const old = streamOf(world, owner);
    const subscribes = world.server.debug.calls('Subscribe');

    await Promise.all([
      expect(owner.extend(id)).rejects.toThrow(),
      expect(owner.newCode(id)).rejects.toThrow(),
    ]);
    await reconnected(world, owner, old.id);
    await world.clock.advance(1);
    expect(world.server.debug.calls('Subscribe')).toBe(subscribes + 1);
    expect(clipboardOf(owner, id).role).toBe('owner');
  });

  test('a bare not_found on a stream a check just opened is checked too, after the back-off step; on a stream open a heartbeat interval, at once', async () => {
    const world = createTestWorld();
    const opened: number[] = [];
    const owner = await open(world, 'Mango', (next) => (req) => {
      if (req.method.name === 'Subscribe') {
        opened.push(world.clock.now());
      }
      return req.method.name === 'ExtendClipboard'
        ? Promise.reject(notFound())
        : next(req);
    });
    const id = await owner.startClipboard([]);
    await streamLasts(world, owner);
    const from = world.clock.now();
    const before = opened.length;
    /** The stream after `old`, once open; the clock doesn't move. */
    const next = async (old: string) => {
      await vi.waitFor(() => {
        expect(streamOf(world, owner).previousStreamId).toBe(old);
        expect(owner.getState().connection).toBe('open');
      });
      return streamOf(world, owner).id;
    };

    // Open a heartbeat interval: checked at once.
    let stream = streamOf(world, owner).id;
    await expect(owner.extend(id)).rejects.toThrow();
    stream = await next(stream);
    // Just opened: each check waits the next step, 1 s, then 2 s.
    for (const step of RECONNECT_BACKOFF.slice(0, 2)) {
      const count = opened.length;
      await expect(owner.extend(id)).rejects.toThrow();
      await settled();
      await world.clock.advance(step - 1);
      await settled();
      expect(opened).toHaveLength(count);
      await world.clock.advance(1);
      stream = await next(stream);
    }
    // Open a heartbeat interval again: at once.
    await streamLasts(world, owner);
    const lasted = world.clock.now();
    await expect(owner.extend(id)).rejects.toThrow();
    await next(stream);

    const [first = 0, second = 0] = RECONNECT_BACKOFF;
    expect(opened.slice(before).map((t) => t - from)).toEqual([
      0,
      first,
      first + second,
      lasted - from,
    ]);
    expect(clipboardOf(owner, id).role).toBe('owner');
  });

  test('a not_found that comes once the stream it named has dropped keeps the card, and reopens nothing more', async () => {
    const world = createTestWorld();
    const tab: { engine?: Engine; drop: () => void } = { drop: () => {} };
    const owner = await open(world, 'Mango', (next) => async (req) => {
      if (req.method.name !== 'ExtendClipboard') {
        return next(req);
      }
      // The stream drops while the call is on its way; the tab sees it go
      // before the answer comes, and the new one isn't open yet.
      world.server.debug.holdEvents(true);
      tab.drop();
      await vi.waitFor(() =>
        expect(tab.engine?.getState().connection).toBe('reconnecting'),
      );
      throw notFound();
    });
    tab.engine = owner;
    const id = await owner.startClipboard([]);
    const subscribes = world.server.debug.calls('Subscribe');
    const old = streamOf(world, owner);
    tab.drop = () => world.server.debug.dropStream(old.id);

    await expect(owner.extend(id)).rejects.toThrow();
    world.server.debug.holdEvents(false);
    await reconnected(world, owner, old.id);
    expect(clipboardOf(owner, id).role).toBe('owner');
    // Only the reconnect after the drop.
    expect(world.server.debug.calls('Subscribe')).toBe(subscribes + 1);
  });
});

describe('item calls the API answers with a gone clipboard or item', () => {
  test('REASON_CLOSED on a download: the clipboard goes before its closed snapshot comes, once', async () => {
    const { world, owner, kiwi, id, itemId } = await shared();
    const closed = closedOf(kiwi);
    // Kiwi hears nothing of the close.
    world.server.debug.holdEvents(true);
    await owner.close(id);

    await expect(kiwi.download(itemId, { kind: 'memory' })).rejects.toThrow();
    expect(kiwi.getState().clipboards).toEqual([]);
    expect(closed.map((c) => c.id)).toEqual([id]);
    world.server.debug.holdEvents(false);
    await world.clock.advance(1);
    expect(closed).toHaveLength(1);
  });

  test('a bare not_found on a download: the stream is reopened, and the item goes once the new stream leaves it out', async () => {
    const { world, owner, kiwi, id, itemId } = await shared();
    const old = streamOf(world, kiwi);
    // Kiwi hears nothing of the delete.
    world.server.debug.holdEvents(true);
    await owner.deleteItem(itemId);

    await expect(kiwi.download(itemId, { kind: 'memory' })).rejects.toThrow();
    // Not yet: the not_found might have been about the stream.
    expect(itemsOf(kiwi, id).map((i) => i.item.id)).toContain(itemId);
    world.server.debug.holdEvents(false);
    await reconnected(world, kiwi, old.id);
    await world.clock.advance(ITEM_REBUILD_WAIT);
    await vi.waitFor(() =>
      expect(itemsOf(kiwi, id).map((i) => i.item.id)).not.toContain(itemId),
    );
    expect(clipboardOf(kiwi, id).role).toBe('member');
  });

  test('a bare not_found on CreateItem: the stream is reopened, and a clipboard it shows open stays', async () => {
    const { armed, intercept } = answerOnce('CreateItem', notFound);
    const world = createTestWorld();
    const owner = await open(world, 'Mango', intercept);
    const id = await owner.startClipboard([]);
    const old = streamOf(world, owner);
    const closed = closedOf(owner);

    armed.on = true;
    await owner
      .addItems(id, [{ kind: 'text', text: 'Hello' }])
      .catch(() => undefined);
    await reconnected(world, owner, old.id);
    expect(clipboardOf(owner, id).role).toBe('owner');
    expect(closed).toEqual([]);
  });

  test('REASON_CLOSED on DeleteItem drops the clipboard', async () => {
    const { armed, intercept } = answerOnce('DeleteItem', closedError);
    const { owner, id, itemId } = await shared({ owner: intercept });
    armed.on = true;
    await expect(owner.deleteItem(itemId)).rejects.toThrow();
    expect(
      owner.getState().clipboards.map((c) => c.clipboard.id),
    ).not.toContain(id);
  });

  test('a bare failed_precondition leaves the item as the stream shows it, and reopens nothing', async () => {
    const { armed, intercept } = answerOnce(
      'DeleteItem',
      () => new ConnectError('Still uploading.', Code.FailedPrecondition),
    );
    const { world, owner, id, itemId } = await shared({ owner: intercept });
    const subscribes = world.server.debug.calls('Subscribe');
    armed.on = true;
    await expect(owner.deleteItem(itemId)).rejects.toThrow();
    expect(itemOf(owner, id, itemId)?.item.state).toBe(Item_State.READY);
    expect(clipboardOf(owner, id).role).toBe('owner');
    expect(world.server.debug.calls('Subscribe')).toBe(subscribes);
  });
});
