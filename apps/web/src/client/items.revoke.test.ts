import type { Interceptor } from '@connectrpc/connect';
import {
  type CreateItemRequest,
  type AddItemKeysRequest,
  type Event,
  Item_State,
  Member_Status,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import {
  createTestWorld,
  streamLasts,
  type TestWorld,
} from '../mock/testing/world';
import type { Clock } from './clock';
import { watchTimers } from './testing/clock';
import { clipboardOf } from './testing/engine';
import { itemOf, itemsOf, lastMine, settle, until } from './testing/items';
import {
  CHECK_CODE,
  deviceIdOf,
  joinAndReveal,
  rowOf,
} from './testing/joining';
import type { Engine } from './types';

/*
 * Revoking a member (docs/items.md, "Cancelling and deleting"): once the owner
 * tab removed a member, or saw its entry end, no content key goes to it again,
 * even when a dishonest server shows it JOINED with the same ID and key, and
 * not even a key wrapped before the removal that hadn't gone out yet. What
 * the member sent before stays readable to the owner.
 */

const SECOND = 1000;

/** Who each CreateItem and AddItemKeys the owner sent carried keys for. */
function recordKeys() {
  const sent: string[][] = [];
  const intercept: Interceptor = (next) => (req) => {
    if (req.method.name === 'CreateItem') {
      const msg = req.message as CreateItemRequest;
      sent.push(msg.keys.map((k) => k.memberId ?? 'owner'));
    } else if (req.method.name === 'AddItemKeys') {
      sent.push([(req.message as AddItemKeysRequest).memberId]);
    }
    return next(req);
  };
  return { sent, intercept };
}

/** While `on`, the stream brings the owner no member's item. */
function hideMembersItems() {
  const hide = { on: false, intercept: undefined as unknown as Interceptor };
  async function* filter(events: AsyncIterable<Event>) {
    for await (const e of events) {
      const item = e.event.case === 'item' ? e.event.value : undefined;
      if (hide.on && item?.memberId !== undefined) {
        continue;
      }
      yield e;
    }
  }
  hide.intercept = (next) => async (req) => {
    const res = await next(req);
    if (!res.stream) {
      return res;
    }
    return { ...res, message: filter(res.message as AsyncIterable<Event>) };
  };
  return hide;
}

async function open(
  world: TestWorld,
  name: string,
  clock?: Clock,
  intercept?: Interceptor,
) {
  const engine = await world.device({ name, clock, intercept });
  await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));
  return engine;
}

/** Mango owns a clipboard and Kiwi joined it with the code. */
async function joined(intercept?: Interceptor) {
  const world = createTestWorld();
  const watched = watchTimers(world.clock);
  const keys = recordKeys();
  const both: Interceptor = (next) =>
    keys.intercept(intercept ? intercept(next) : next);
  const owner = await open(world, 'Mango', watched.clock, both);
  const joiner = await open(world, 'Kiwi');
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
  return { world, watched, keys, owner, joiner, id, memberId };
}

/** Sends a text and waits until the owner's tab has it READY. */
async function send(world: TestWorld, owner: Engine, id: string, text: string) {
  await owner.addItems(id, [{ kind: 'text', text }]);
  const sent = lastMine(owner, id);
  await until(world.clock, () =>
    expect(itemOf(owner, id, sent.item.id)?.item.state).toBe(Item_State.READY),
  );
  return sent.item.id;
}

/** The server shows the ended entry JOINED again, same ID, same key. */
async function rejoin(
  world: TestWorld,
  owner: Engine,
  joiner: Engine,
  id: string,
  memberId: string,
) {
  world.server.debug.patchMember(id, memberId, {
    status: Member_Status.JOINED,
  });
  await vi.waitFor(() =>
    expect(rowOf(owner, id, joiner).member.status).toBe(Member_Status.JOINED),
  );
  // Not shown as in, and given nothing.
  expect(rowOf(owner, id, joiner).warning).toBe('not-approved');
}

/**
 * Nothing reached `memberId` after the revocation: no call carried a key for
 * it (`sent`, from then on), and no item lists it as a reader.
 */
async function expectNoKeys(
  world: TestWorld,
  owner: Engine,
  id: string,
  memberId: string,
  later: string,
  sent: string[][],
) {
  // Anything on its way would have gone by now.
  await world.clock.advance(5 * SECOND);
  expect(sent.flat()).not.toContain(memberId);
  expect(world.server.debug.calls('AddItemKeys')).toBe(0);
  expect(itemOf(owner, id, later)?.item.readers).toEqual([]);
  for (const i of itemsOf(owner, id)) {
    expect(i.item.readers.map((r) => r.memberId)).not.toContain(memberId);
  }
}

describe('a member this tab revoked gets no key again', () => {
  test('removed, then shown JOINED again: no key for the next item, none for the earlier one', async () => {
    const { world, keys, owner, joiner, id, memberId } = await joined();
    const first = await send(world, owner, id, 'before');
    await until(world.clock, () =>
      expect(itemOf(joiner, id, first)?.readable).toBe(true),
    );
    expect(keys.sent).toEqual([[memberId]]);

    keys.sent.length = 0;
    await owner.removeMember(id, memberId);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, joiner).member.status).toBe(
        Member_Status.REMOVED,
      ),
    );
    await rejoin(world, owner, joiner, id, memberId);
    const later = await send(world, owner, id, 'after');
    await expectNoKeys(world, owner, id, memberId, later, keys.sent);
  });

  test("a removed member's earlier item still opens and downloads for the owner", async () => {
    // The owner tab sees Kiwi's item only after the removal, so its key is
    // unwrapped then, with the key Kiwi was approved with.
    const hide = hideMembersItems();
    const { world, owner, joiner, id, memberId } = await joined(hide.intercept);
    hide.on = true;
    await joiner.addItems(id, [{ kind: 'text', text: 'Sent before' }]);
    const sent = lastMine(joiner, id);
    await until(world.clock, () =>
      expect(itemOf(joiner, id, sent.item.id)?.item.state).toBe(
        Item_State.READY,
      ),
    );
    expect(itemOf(owner, id, sent.item.id)).toBe(undefined);

    await owner.removeMember(id, memberId);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, joiner).member.status).toBe(
        Member_Status.REMOVED,
      ),
    );
    // A new stream sends the clipboard's items again, Kiwi's among them.
    hide.on = false;
    const [stream] = world.server.debug.streams(deviceIdOf(owner));
    world.server.debug.dropStream(stream!.id);
    await until(world.clock, () =>
      expect(itemOf(owner, id, sent.item.id)).toMatchObject({
        readable: true,
        header: { textPreview: 'Sent before' },
        item: { state: Item_State.READY, memberId },
      }),
    );
    const blob = await settle(
      world.clock,
      owner.download(sent.item.id, { kind: 'memory' }),
    );
    expect(await (blob as Blob).text()).toBe('Sent before');
  });

  test('seen leaving, then shown JOINED again: no key for the next item, none for the earlier one', async () => {
    const { world, keys, owner, joiner, id, memberId } = await joined();
    const first = await send(world, owner, id, 'before');
    await until(world.clock, () =>
      expect(itemOf(joiner, id, first)?.readable).toBe(true),
    );

    keys.sent.length = 0;
    await joiner.leave(id);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, joiner).member.status).toBe(Member_Status.LEFT),
    );
    await rejoin(world, owner, joiner, id, memberId);
    const later = await send(world, owner, id, 'after');
    await expectNoKeys(world, owner, id, memberId, later, keys.sent);
  });

  test('a CreateItem whose keys were wrapped before the removal goes without its key', async () => {
    const { world, watched, keys, owner, joiner, id, memberId } =
      await joined();
    const [stream] = world.server.debug.streams(deviceIdOf(owner));
    // Open a heartbeat interval, so it's reopened at once once dropped.
    await streamLasts(world, owner);
    // The new stream's events wait: the tab stays reconnecting meanwhile.
    world.server.debug.holdEvents(true);
    world.server.debug.dropStream(stream!.id);
    await vi.waitFor(() =>
      expect(owner.getState().connection).toBe('reconnecting'),
    );
    // The item's keys are wrapped, Kiwi's among them; CreateItem waits for
    // the stream (its wait is a timer).
    const before = watched.live.size;
    const adding = owner.addItems(id, [{ kind: 'text', text: 'held' }]);
    await vi.waitFor(() => expect(watched.live.size).toBeGreaterThan(before));
    const removing = owner.removeMember(id, memberId);
    // The stream comes back: both calls go.
    world.server.debug.holdEvents(false);
    await adding;
    await removing;
    const sent = lastMine(owner, id);
    await until(world.clock, () =>
      expect(itemOf(owner, id, sent.item.id)?.item.state).toBe(
        Item_State.READY,
      ),
    );
    expect(world.server.debug.calls('CreateItem')).toBe(1);
    await expectNoKeys(world, owner, id, memberId, sent.item.id, keys.sent);
    expect(itemOf(joiner, id, sent.item.id)).toBe(undefined);
  });

  test('an AddItemKeys wrapped before the removal never goes', async () => {
    const world = createTestWorld();
    const watched = watchTimers(world.clock);
    const keys = recordKeys();
    const owner = await open(world, 'Mango', watched.clock, keys.intercept);
    const kiwi = await open(world, 'Kiwi');
    const id = await owner.startClipboard([]);
    await owner.invite(deviceIdOf(kiwi), id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.phase).toBe('revealed'),
    );
    await kiwi.acceptInvite(id);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).awaitingLetIn).toBe(true),
    );
    const memberId = rowOf(owner, id, kiwi).member.id;
    const item = await send(world, owner, id, 'for Kiwi, later');

    const [stream] = world.server.debug.streams(deviceIdOf(owner));
    // Open a heartbeat interval, so it's reopened at once once dropped.
    await streamLasts(world, owner);
    // The new stream's events wait: the tab stays reconnecting meanwhile.
    world.server.debug.holdEvents(true);
    world.server.debug.dropStream(stream!.id);
    await vi.waitFor(() =>
      expect(owner.getState().connection).toBe('reconnecting'),
    );
    // Let in makes no call: its AddItemKeys is wrapped, then waits for the
    // stream.
    const before = watched.live.size;
    await owner.letIn(id, memberId);
    await vi.waitFor(() => expect(watched.live.size).toBeGreaterThan(before));
    const removing = owner.removeMember(id, memberId);
    world.server.debug.holdEvents(false);
    await removing;
    await expectNoKeys(world, owner, id, memberId, item, keys.sent);
    expect(itemsOf(kiwi, id)).toEqual([]);
  });
});
