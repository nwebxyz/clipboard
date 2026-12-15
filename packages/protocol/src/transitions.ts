import { Item_State, Member_Status } from '@clipboard/proto-gen';

/*
 * Allowed state changes, as lookup tables transcribed from the diagrams. `null` stands for "no
 * entry yet" (`[*]` in the diagram). A move that isn't listed is refused, and so is a move from
 * or to `UNKNOWN`, which is the proto default and no state at all.
 */

/** Where a member entry may start. */
const MEMBER_START: ReadonlySet<Member_Status> = new Set([
  Member_Status.INVITED,
  Member_Status.PENDING,
]);

/**
 * The arrows of the member `stateDiagram-v2` in docs/joining.md. DECLINED, REJECTED, CANCELLED,
 * LEFT and REMOVED are final: their only arrow leaves the diagram (`--> [*]`) when the API deletes
 * the entry after `PRESENCE_TTL`, which is no status.
 */
const MEMBER_MOVES: Partial<Record<Member_Status, ReadonlySet<Member_Status>>> =
  {
    [Member_Status.INVITED]: new Set([
      Member_Status.PENDING,
      Member_Status.DECLINED,
      Member_Status.CANCELLED,
    ]),
    [Member_Status.PENDING]: new Set([
      Member_Status.JOINED,
      Member_Status.DECLINED,
      Member_Status.REJECTED,
      Member_Status.CANCELLED,
    ]),
    [Member_Status.JOINED]: new Set([
      Member_Status.LEFT,
      Member_Status.REMOVED,
    ]),
  };

/** Where an item may start. */
const ITEM_START: ReadonlySet<Item_State> = new Set([Item_State.UPLOADING]);

/**
 * The arrows of the item diagram in docs/transfer-protocol.md. FAILED, CANCELLED and DELETED are
 * final. "Every item goes when the clipboard closes" removes the item rather than moving it, so it
 * has no arrow here.
 */
const ITEM_MOVES: Partial<Record<Item_State, ReadonlySet<Item_State>>> = {
  [Item_State.UPLOADING]: new Set([
    Item_State.READY,
    Item_State.FAILED,
    Item_State.CANCELLED,
  ]),
  [Item_State.READY]: new Set([Item_State.DELETED]),
};

/** Whether a member entry may go from `from` to `to`. `from` is `null` when there is no entry yet. */
export function canMemberMove(
  from: Member_Status | null,
  to: Member_Status,
): boolean {
  const targets = from === null ? MEMBER_START : MEMBER_MOVES[from];
  return targets?.has(to) ?? false;
}

/** Whether an item may go from `from` to `to`. `from` is `null` when there is no item yet. */
export function canItemMove(from: Item_State | null, to: Item_State): boolean {
  const targets = from === null ? ITEM_START : ITEM_MOVES[from];
  return targets?.has(to) ?? false;
}
