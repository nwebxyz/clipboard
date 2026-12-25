import { clone, create } from '@bufbuild/protobuf';
import {
  Clipboard_State,
  type Event,
  EventSchema,
  type Item,
  Item_State,
  type ItemRecord,
  type ItemRecord_Reader,
  ItemSchema,
  Member_Status,
  type MemberRecord,
} from '@clipboard/proto-gen';
import {
  type ClipboardEntry,
  now,
  type OpenStream,
  type ServerState,
} from './state';

/*
 * An item's life, shared by every handler that touches one (docs/items.md):
 * each tab's own view of it ("Who sees what"), sending it to the tabs that see
 * it, and the ways it ends without a call of its own: its uploader's tab
 * going, a member leaving, the owner going, the clipboard closing.
 *
 * A final state (CANCELLED, FAILED, DELETED) is sent once, to every tab that
 * saw the item, and then the record, its wrapped keys and its blob go.
 */

const FINAL = new Set([
  Item_State.CANCELLED,
  Item_State.FAILED,
  Item_State.DELETED,
]);

export const isFinal = (state: Item_State) => FINAL.has(state);

/** The clipboard's owner tab, while the owner is there. */
export function isOwnerTab(entry: ClipboardEntry, stream: OpenStream): boolean {
  const r = entry.record;
  return (
    r.ownerStreamId === stream.id &&
    r.owner?.deviceId === stream.deviceId &&
    r.ownerLeftAt === undefined
  );
}

/** The JOINED entry `stream` holds in the clipboard, if any. */
export function joinedEntryOf(
  entry: ClipboardEntry,
  stream: OpenStream,
): MemberRecord | undefined {
  return entry.members.find(
    (m) =>
      m.streamId === stream.id &&
      m.deviceId === stream.deviceId &&
      m.status === Member_Status.JOINED,
  );
}

function itemOf(
  rec: ItemRecord,
  wrappedKey?: Uint8Array,
  readers: readonly ItemRecord_Reader[] = [],
): Item {
  const item = create(ItemSchema, {
    id: rec.id,
    clipboardId: rec.clipboardId,
    memberId: rec.memberId,
    kind: rec.kind,
    size: rec.size,
    encryptedHeader: rec.encryptedHeader,
    state: rec.state,
    uploadedSize: rec.uploadedSize,
    wrappedKey,
    wrapAlgorithm: rec.wrapAlgorithm,
    readers: readers.map((r) => ({
      memberId: r.memberId ?? '',
      downloadedAt: r.downloadedAt,
      downloadingSince: r.downloadingSince,
    })),
    createdAt: rec.createdAt,
    readyAt: rec.readyAt,
    endedAt: rec.endedAt,
  });
  // A copy that shares nothing with the record.
  return clone(ItemSchema, item);
}

/** The owner's view: its own items with their readers, members' with its key. */
function ownerViewOf(rec: ItemRecord): Item | undefined {
  if (rec.memberId === undefined) {
    return itemOf(rec, undefined, rec.readers);
  }
  const key = rec.readers.find((r) => r.memberId === undefined);
  return key && itemOf(rec, key.wrappedKey);
}

/**
 * The item as `stream` sees it, or undefined when it doesn't: the owner tab
 * sees its own items and every member's, a joined member the owner's items it
 * holds a key for and its own, and nobody sees another member's items.
 */
export function itemViewFor(
  entry: ClipboardEntry,
  rec: ItemRecord,
  stream: OpenStream,
): Item | undefined {
  if (entry.record.state !== Clipboard_State.OPEN) {
    return undefined;
  }
  if (isOwnerTab(entry, stream)) {
    return ownerViewOf(rec);
  }
  const m = joinedEntryOf(entry, stream);
  if (m === undefined) {
    return undefined;
  }
  // Its own, whose one reader is the owner.
  if (rec.memberId === m.id) {
    return itemOf(rec, undefined, rec.readers);
  }
  if (rec.memberId !== undefined) {
    return undefined;
  }
  const key = rec.readers.find((r) => r.memberId === m.id);
  return key && itemOf(rec, key.wrappedKey);
}

export function itemEvent(item: Item): Event {
  return create(EventSchema, { event: { case: 'item', value: item } });
}

export function itemsIn(state: ServerState, clipboardId: string): ItemRecord[] {
  return [...state.items.values()].filter((r) => r.clipboardId === clipboardId);
}

/** What a new stream gets after the clipboard: each item it sees. */
export function itemEventsFor(
  state: ServerState,
  entry: ClipboardEntry,
  stream: OpenStream,
): Event[] {
  return itemsIn(state, entry.record.id).flatMap((rec) => {
    const view = itemViewFor(entry, rec, stream);
    return view ? [itemEvent(view)] : [];
  });
}

/** Sends the item's state to every tab that sees it, and to the listeners. */
export function publishItem(
  state: ServerState,
  entry: ClipboardEntry,
  rec: ItemRecord,
): void {
  const final = isFinal(rec.state);
  for (const stream of state.streams.values()) {
    const view = itemViewFor(entry, rec, stream);
    if (view === undefined) {
      continue;
    }
    // Its keys go with it.
    if (final) {
      view.wrappedKey = undefined;
    }
    stream.queue.push(itemEvent(view));
  }
  const owner = ownerViewOf(rec);
  if (owner) {
    for (const fn of state.listeners.item) {
      fn(owner);
    }
  }
}

/** Ends an item: its final state goes out once, then it's gone. */
export function endItem(
  state: ServerState,
  entry: ClipboardEntry,
  rec: ItemRecord,
  to: Item_State,
): void {
  if (isFinal(rec.state)) {
    return;
  }
  rec.state = to;
  rec.endedAt = now(state);
  rec.updatedAt = rec.endedAt;
  rec.uploadId = '';
  state.storage.remove(rec.id);
  publishItem(state, entry, rec);
  rec.readers = [];
  state.items.delete(rec.id);
}

/** The clipboard closed: every item goes with it, with no event of its own. */
export function dropItems(state: ServerState, clipboardId: string): void {
  for (const rec of itemsIn(state, clipboardId)) {
    state.storage.remove(rec.id);
    state.items.delete(rec.id);
  }
}

/** A member left or was removed: its uploads fail and its keys go. */
export function memberGone(
  state: ServerState,
  entry: ClipboardEntry,
  m: MemberRecord,
): void {
  for (const rec of itemsIn(state, entry.record.id)) {
    if (rec.memberId === m.id) {
      if (rec.state === Item_State.UPLOADING) {
        endItem(state, entry, rec, Item_State.FAILED);
      }
      continue;
    }
    const before = rec.readers.length;
    rec.readers = rec.readers.filter((r) => r.memberId !== m.id);
    if (rec.readers.length !== before) {
      publishItem(state, entry, rec);
    }
  }
}

/**
 * The owner is gone: nobody can read members' items any more, so their
 * uploads fail and their ready items go. The owner's uploads fail too; its
 * ready items stay for the members to download until the clipboard closes.
 */
export function ownerGone(state: ServerState, entry: ClipboardEntry): void {
  for (const rec of itemsIn(state, entry.record.id)) {
    if (rec.state === Item_State.UPLOADING) {
      endItem(state, entry, rec, Item_State.FAILED);
    } else if (rec.memberId !== undefined) {
      endItem(state, entry, rec, Item_State.DELETED);
    }
  }
}

/** A reconnect took the tab's clipboards over: its uploads come along. */
export function moveUploads(
  state: ServerState,
  fromStreamId: string,
  toStreamId: string,
  clipboardIds: ReadonlySet<string>,
): void {
  for (const rec of state.items.values()) {
    if (rec.streamId === fromStreamId && clipboardIds.has(rec.clipboardId)) {
      rec.streamId = toStreamId;
    }
  }
}

/**
 * A stream closed: its uploads fail once PRESENCE_TTL passes with no reconnect
 * taking them over (docs/items.md, "An item").
 */
export function expireUploads(state: ServerState, streamId: string): void {
  state.opts.clock.setTimeout(() => {
    for (const rec of [...state.items.values()]) {
      if (rec.streamId !== streamId || rec.state !== Item_State.UPLOADING) {
        continue;
      }
      const entry = state.clipboards.get(rec.clipboardId);
      if (entry) {
        endItem(state, entry, rec, Item_State.FAILED);
      }
    }
  }, state.opts.presenceTtlMs);
}
