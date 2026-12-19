import { Item_State, Member_Status } from '@clipboard/proto-gen';
import { describe, expect, test } from 'vitest';
import { canItemMove, canMemberMove } from './transitions';

type MemberMove = [from: Member_Status | null, to: Member_Status];
type ItemMove = [from: Item_State | null, to: Item_State];

/** Every arrow of the member `stateDiagram-v2` in docs/joining.md. `null` is `[*]`: no entry yet. */
const MEMBER_ARROWS: MemberMove[] = [
  [null, Member_Status.INVITED],
  [Member_Status.INVITED, Member_Status.PENDING],
  [null, Member_Status.PENDING],
  [Member_Status.PENDING, Member_Status.JOINED],
  [Member_Status.INVITED, Member_Status.DECLINED],
  [Member_Status.PENDING, Member_Status.DECLINED],
  [Member_Status.PENDING, Member_Status.REJECTED],
  [Member_Status.INVITED, Member_Status.CANCELLED],
  [Member_Status.PENDING, Member_Status.CANCELLED],
  [Member_Status.JOINED, Member_Status.LEFT],
  [Member_Status.JOINED, Member_Status.REMOVED],
];

/** The item diagram in docs/transfer-protocol.md. */
const ITEM_ARROWS: ItemMove[] = [
  [null, Item_State.UPLOADING],
  [Item_State.UPLOADING, Item_State.READY],
  [Item_State.UPLOADING, Item_State.FAILED],
  [Item_State.UPLOADING, Item_State.CANCELLED],
  [Item_State.READY, Item_State.DELETED],
];

/** Every value of a numeric enum, UNKNOWN included. */
function valuesOf<T extends number>(e: Record<string, string | T>): T[] {
  return Object.values(e).filter((v): v is T => typeof v === 'number');
}

describe('member entry', () => {
  test.each(MEMBER_ARROWS)('%s -> %s is allowed', (from, to) => {
    expect(canMemberMove(from, to)).toBe(true);
  });

  test.each<MemberMove>([
    [Member_Status.JOINED, Member_Status.PENDING],
    [Member_Status.LEFT, Member_Status.JOINED],
    [Member_Status.REJECTED, Member_Status.PENDING],
    [null, Member_Status.JOINED],
    [Member_Status.INVITED, Member_Status.JOINED],
  ])('%s -> %s is refused', (from, to) => {
    expect(canMemberMove(from, to)).toBe(false);
  });

  test('exactly the arrows of the diagram are allowed, nothing else', () => {
    const states = valuesOf<Member_Status>(Member_Status);
    const froms: (Member_Status | null)[] = [null, ...states];
    const allowed = new Set<string>(
      MEMBER_ARROWS.map(([from, to]) => `${from}>${to}`),
    );
    let seen = 0;
    for (const from of froms) {
      for (const to of states) {
        const expected = allowed.has(`${from}>${to}`);
        expect(canMemberMove(from, to), `${from} -> ${to}`).toBe(expected);
        if (expected) {
          seen++;
        }
      }
    }
    expect(seen).toBe(MEMBER_ARROWS.length);
  });

  test('an ended entry never comes back, and a status never moves to itself', () => {
    for (const ended of [
      Member_Status.DECLINED,
      Member_Status.REJECTED,
      Member_Status.CANCELLED,
      Member_Status.LEFT,
      Member_Status.REMOVED,
    ]) {
      for (const to of valuesOf<Member_Status>(Member_Status)) {
        expect(canMemberMove(ended, to)).toBe(false);
      }
    }
    for (const same of valuesOf<Member_Status>(Member_Status)) {
      expect(canMemberMove(same, same)).toBe(false);
    }
  });

  test('UNKNOWN is not a status an entry can have', () => {
    for (const from of [null, ...valuesOf<Member_Status>(Member_Status)]) {
      expect(canMemberMove(from, Member_Status.UNKNOWN)).toBe(false);
    }
    for (const to of valuesOf<Member_Status>(Member_Status)) {
      expect(canMemberMove(Member_Status.UNKNOWN, to)).toBe(false);
    }
  });
});

describe('item', () => {
  test.each(ITEM_ARROWS)('%s -> %s is allowed', (from, to) => {
    expect(canItemMove(from, to)).toBe(true);
  });

  test.each<ItemMove>([
    [Item_State.READY, Item_State.UPLOADING],
    [Item_State.DELETED, Item_State.READY],
  ])('%s -> %s is refused', (from, to) => {
    expect(canItemMove(from, to)).toBe(false);
  });

  test('exactly the arrows of the diagram are allowed, nothing else', () => {
    const states = valuesOf<Item_State>(Item_State);
    const froms: (Item_State | null)[] = [null, ...states];
    const allowed = new Set<string>(
      ITEM_ARROWS.map(([from, to]) => `${from}>${to}`),
    );
    let seen = 0;
    for (const from of froms) {
      for (const to of states) {
        const expected = allowed.has(`${from}>${to}`);
        expect(canItemMove(from, to), `${from} -> ${to}`).toBe(expected);
        if (expected) {
          seen++;
        }
      }
    }
    expect(seen).toBe(ITEM_ARROWS.length);
  });

  test('a final state never moves, and UNKNOWN is not a state an item can have', () => {
    for (const final of [
      Item_State.FAILED,
      Item_State.CANCELLED,
      Item_State.DELETED,
    ]) {
      for (const to of valuesOf<Item_State>(Item_State)) {
        expect(canItemMove(final, to)).toBe(false);
      }
    }
    for (const from of [null, ...valuesOf<Item_State>(Item_State)]) {
      expect(canItemMove(from, Item_State.UNKNOWN)).toBe(false);
    }
  });
});
