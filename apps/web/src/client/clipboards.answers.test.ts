import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import {
  ClipboardError_Reason,
  ClipboardErrorSchema,
  Item_State,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import { createTestWorld, type TestWorld } from '../mock/testing/world.js';
import { clipboardOf } from './testing/engine.js';
import { itemOf, itemsOf, lastMine, until } from './testing/items.js';
import { CHECK_CODE, joinAndReveal, rowOf } from './testing/joining.js';
import type { ClosedClipboard, Engine } from './types.js';

/*
 * What the tab does with the API's answer that a clipboard or an item is
 * gone (docs/clipboards.md and docs/items.md, "Errors the client acts on"):
 * a clipboard that has closed, or is unknown while the stream the call named
 * is open, goes as a closed snapshot would take it; an unknown item goes from
 * the list; a bare failed_precondition leaves the item to the stream.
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
    if (!armed.on || req.method.name !== method) return next(req);
    armed.on = false;
    return Promise.reject(err());
  };
  return { armed, intercept };
}

function closedOf(engine: Engine): ClosedClipboard[] {
  const closed: ClosedClipboard[] = [];
  engine.onClosed((c) => closed.push(c));
  return closed;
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

describe('the owner calls on a clipboard the API says is gone', () => {
  test.each([
    ['Extend', 'REASON_CLOSED', 'ExtendClipboard', closedError],
    ['Extend', 'not_found', 'ExtendClipboard', notFound],
    ['New code', 'REASON_CLOSED', 'CreateClipboardCode', closedError],
    ['New code', 'not_found', 'CreateClipboardCode', notFound],
  ])(
    '%s answered %s: rejects, and the card goes as a closed snapshot would take it',
    async (_, __, method, err) => {
      const world = createTestWorld();
      const { armed, intercept } = answerOnce(method, err);
      const owner = await open(world, 'Mango', intercept);
      const id = await owner.startClipboard([]);
      const closed = closedOf(owner);

      armed.on = true;
      const call =
        method === 'ExtendClipboard' ? owner.extend(id) : owner.newCode(id);
      await expect(call).rejects.toThrow();
      expect(owner.getState().clipboards).toEqual([]);
      expect(closed.map((c) => c.id)).toEqual([id]);
    },
  );

  test.each([
    ['REASON_CLOSED', closedError],
    ['not_found', notFound],
  ])(
    'Close answered %s: closed already, as asked; the card goes at once',
    async (_, err) => {
      const world = createTestWorld();
      const { armed, intercept } = answerOnce('CloseClipboard', err);
      const owner = await open(world, 'Mango', intercept);
      const id = await owner.startClipboard([]);
      const closed = closedOf(owner);
      // No closed snapshot comes meanwhile.
      world.server.debug.holdEvents(true);

      armed.on = true;
      await owner.close(id);
      expect(owner.getState().clipboards).toEqual([]);
      expect(closed.map((c) => c.id)).toEqual([id]);
    },
  );

  test('a not_found that comes once the stream it named has dropped keeps the card', async () => {
    const world = createTestWorld();
    const tab: { engine?: Engine; drop: () => void } = { drop: () => {} };
    const owner = await open(world, 'Mango', (next) => async (req) => {
      if (req.method.name !== 'ExtendClipboard') return next(req);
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
    const [stream] = world.server.debug.streams(owner.getState().self.deviceId);
    tab.drop = () => world.server.debug.dropStream(stream?.id ?? '');

    await expect(owner.extend(id)).rejects.toThrow();
    world.server.debug.holdEvents(false);
    await vi.waitFor(() => expect(owner.getState().connection).toBe('open'));
    expect(clipboardOf(owner, id).role).toBe('owner');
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

  test('not_found on a download: the item goes from the list, the clipboard stays', async () => {
    const { world, owner, kiwi, id, itemId } = await shared();
    // Kiwi hears nothing of the delete.
    world.server.debug.holdEvents(true);
    await owner.deleteItem(itemId);

    await expect(kiwi.download(itemId, { kind: 'memory' })).rejects.toThrow();
    expect(itemsOf(kiwi, id).map((i) => i.item.id)).not.toContain(itemId);
    expect(clipboardOf(kiwi, id).clipboard.id).toBe(id);
  });

  test('not_found on CreateItem: the clipboard is unknown, and goes', async () => {
    const { armed, intercept } = answerOnce('CreateItem', notFound);
    const world = createTestWorld();
    const owner = await open(world, 'Mango', intercept);
    const id = await owner.startClipboard([]);
    const closed = closedOf(owner);

    armed.on = true;
    await owner
      .addItems(id, [{ kind: 'text', text: 'Hello' }])
      .catch(() => undefined);
    await vi.waitFor(() => expect(owner.getState().clipboards).toEqual([]));
    expect(closed.map((c) => c.id)).toEqual([id]);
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

  test('a bare failed_precondition leaves the item as the stream shows it', async () => {
    const { armed, intercept } = answerOnce(
      'DeleteItem',
      () => new ConnectError('Still uploading.', Code.FailedPrecondition),
    );
    const { owner, id, itemId } = await shared({ owner: intercept });
    armed.on = true;
    await expect(owner.deleteItem(itemId)).rejects.toThrow();
    expect(itemOf(owner, id, itemId)?.item.state).toBe(Item_State.READY);
    expect(clipboardOf(owner, id).role).toBe('owner');
  });
});
