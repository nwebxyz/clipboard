import { PRESENCE_TTL } from '@clipboard/config';
import { Item_State, Member_Status } from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import { createTestWorld, type TestWorld } from '../mock/testing/world.js';
import { clipboardOf } from './testing/engine.js';
import { itemOf, lastMine, settle, until } from './testing/items.js';
import { CHECK_CODE, joinAndReveal, rowOf } from './testing/joining.js';
import type { Engine } from './types.js';

/*
 * The owner tab keeps each member's name for as long as it holds that
 * member's items, even after the member's entry ends and drops out of
 * `Clipboard.members` (docs/items.md, "Who sees what").
 */

const SECOND = 1000;

async function open(world: TestWorld, name: string): Promise<Engine> {
  const engine = await world.device({ name });
  await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));
  return engine;
}

/** Mango owns a clipboard; Kiwi joined it and sent a text back. */
async function sentBack() {
  const world = createTestWorld();
  const owner = await open(world, 'Mango');
  const kiwi = await open(world, 'Kiwi');
  const id = await owner.startClipboard([]);
  await joinAndReveal(kiwi, id, clipboardOf(owner, id).clipboard.code);
  await vi.waitFor(() =>
    expect(rowOf(owner, id, kiwi).checkCode).toMatch(CHECK_CODE),
  );
  const memberId = rowOf(owner, id, kiwi).member.id;
  await owner.approve(id, memberId);
  await vi.waitFor(() =>
    expect(clipboardOf(kiwi, id).join?.phase).toBe('joined'),
  );
  await kiwi.addItems(id, [{ kind: 'text', text: 'Boarding at gate 12' }]);
  const itemId = lastMine(kiwi, id).item.id;
  await until(world.clock, () =>
    expect(itemOf(owner, id, itemId)).toMatchObject({
      readable: true,
      item: { state: Item_State.READY },
    }),
  );
  return { world, owner, kiwi, id, memberId, itemId };
}

describe("the owner keeps a departed member's name", () => {
  test('a member that left and dropped out of the snapshot is still named, and its item still reads', async () => {
    const { world, owner, kiwi, id, memberId, itemId } = await sentBack();
    // While its entry is listed, the snapshot names it.
    expect(clipboardOf(owner, id).departed).toEqual([]);

    await kiwi.leave(id);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).member.status).toBe(Member_Status.LEFT),
    );
    // The API drops an ended entry PRESENCE_TTL after it ended.
    await world.clock.advance(PRESENCE_TTL + SECOND);
    await vi.waitFor(() =>
      expect(clipboardOf(owner, id).clipboard.members).toEqual([]),
    );

    expect(clipboardOf(owner, id).departed).toEqual([
      { memberId, name: 'Kiwi' },
    ]);
    expect(itemOf(owner, id, itemId)).toMatchObject({
      readable: true,
      item: { memberId },
    });
    const blob = await settle(
      world.clock,
      owner.download(itemId, { kind: 'memory' }),
    );
    expect(await (blob as Blob).text()).toBe('Boarding at gate 12');
  });

  test('so is a member the owner removed', async () => {
    const { world, owner, id, memberId } = await sentBack();
    await owner.removeMember(id, memberId);
    await world.clock.advance(PRESENCE_TTL + SECOND);
    await vi.waitFor(() =>
      expect(clipboardOf(owner, id).clipboard.members).toEqual([]),
    );
    expect(clipboardOf(owner, id).departed).toEqual([
      { memberId, name: 'Kiwi' },
    ]);
  });

  test('a member that never got in is not named', async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango');
    const lychee = await open(world, 'Lychee');
    const id = await owner.startClipboard([]);
    await joinAndReveal(lychee, id, clipboardOf(owner, id).clipboard.code);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, lychee).checkCode).toMatch(CHECK_CODE),
    );
    await owner.reject(id, rowOf(owner, id, lychee).member.id);
    await world.clock.advance(PRESENCE_TTL + SECOND);
    await vi.waitFor(() =>
      expect(clipboardOf(owner, id).clipboard.members).toEqual([]),
    );
    expect(clipboardOf(owner, id).departed).toEqual([]);
  });
});
