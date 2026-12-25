import { type Timestamp, timestampMs } from '@bufbuild/protobuf/wkt';
import {
  type Clipboard,
  Clipboard_State,
  type Item,
  Item_State,
  type Member,
  Member_Status,
  Member_Via,
} from '@clipboard/proto-gen';

/*
 * Activity log entries: the lines of a clipboard's log, worked out from what changed between two
 * views of the clipboard. The log itself is the client's, in memory (docs/transfer-protocol.md,
 * "Activity log"); this only says which lines a view adds. Names and file names are the client's
 * to look up from the member and item ids.
 */

/**
 * What happened.
 *
 * - `asked-to-join`: a device asked to join with the code or as one of the account's devices.
 * - `joined`: joined with the code, once the owner approved. `accepted-invite`: joined by accepting
 *   the owner's invite. `joined-on-its-own`: an own device joined without a click.
 * - `declined`: the invited device said no. `rejected`: the owner said no. `cancelled`: withdrawn
 *   while waiting.
 * - `left`, `removed`: a joined member left, or the owner removed it.
 * - `sent`: an item is ready. `downloaded`: a reader has the whole item, for the first time.
 *   `deleted`: an item was deleted.
 * - `new-code`: the code of a clipboard that is still open changed (the owner's log only). `closed`: the
 *   clipboard closed.
 */
export type ActivityKind =
  | 'asked-to-join'
  | 'joined'
  | 'joined-on-its-own'
  | 'accepted-invite'
  | 'declined'
  | 'rejected'
  | 'cancelled'
  | 'left'
  | 'removed'
  | 'sent'
  | 'downloaded'
  | 'deleted'
  | 'new-code'
  | 'closed';

/**
 * One line of the log.
 *
 * - `atMs`: epoch milliseconds.
 * - `memberId`: the member the line is about. Absent when it's the owner, and for the lines about
 *   the clipboard itself. For `sent` and `deleted` it is the item's uploader, for `downloaded` the
 *   reader.
 * - `itemId`: set on `sent`, `downloaded` and `deleted`.
 */
export interface ActivityEntry {
  atMs: number;
  kind: ActivityKind;
  memberId?: string;
  itemId?: string;
}

/** A clipboard as one tab sees it at one moment: the stream's `Clipboard` and the tab's items. */
export interface ClipboardView {
  clipboard: Clipboard;
  items: readonly Item[];
}

/**
 * Who the log is for. The owner tab sees everything. A member tab sees only what involves it: its
 * own entry, the owner's items, its own items, its own downloads and the owner's of what it sent
 * (docs/transfer-protocol.md, "Activity log"), plus the clipboard closing. A new code is the
 * owner's alone.
 *
 * A tab's own downloads aren't in its views, which list only the readers of what it sent: the
 * client logs those itself.
 */
export type ActivityViewer =
  { role: 'owner' } | { role: 'member'; memberId: string };

/** A timestamp as epoch milliseconds, or `fallbackMs` when the snapshot has none. */
function msOf(timestamp: Timestamp | undefined, fallbackMs: number): number {
  return timestamp === undefined ? fallbackMs : timestampMs(timestamp);
}

/** An entry without the optional fields that are not set, so none is present as `undefined`. */
function entry(
  atMs: number,
  kind: ActivityKind,
  memberId?: string,
  itemId?: string,
): ActivityEntry {
  const e: ActivityEntry = { atMs, kind };
  if (memberId !== undefined) {
    e.memberId = memberId;
  }
  if (itemId !== undefined) {
    e.itemId = itemId;
  }
  return e;
}

/** What a member entry that reached JOINED is logged as, by how it started. */
function joinedKind(via: Member_Via): ActivityKind {
  switch (via) {
    case Member_Via.ACCOUNT:
      return 'joined-on-its-own';
    case Member_Via.INVITE:
      return 'accepted-invite';
    default:
      return 'joined';
  }
}

/**
 * The line for a member entry that has just got its status (it is new, or its status changed), or
 * `undefined` for a status that has no line: an invite, and an invite the invited device accepted
 * (it is logged once the member joined).
 */
function memberEntry(m: Member, nowMs: number): ActivityEntry | undefined {
  switch (m.status) {
    case Member_Status.PENDING:
      return m.via === Member_Via.INVITE
        ? undefined
        : entry(msOf(m.createdAt, nowMs), 'asked-to-join', m.id);
    case Member_Status.JOINED:
      return entry(msOf(m.joinedAt, nowMs), joinedKind(m.via), m.id);
    case Member_Status.DECLINED:
      return entry(msOf(m.endedAt, nowMs), 'declined', m.id);
    case Member_Status.REJECTED:
      return entry(msOf(m.endedAt, nowMs), 'rejected', m.id);
    case Member_Status.CANCELLED:
      return entry(msOf(m.endedAt, nowMs), 'cancelled', m.id);
    case Member_Status.LEFT:
      return entry(msOf(m.endedAt, nowMs), 'left', m.id);
    case Member_Status.REMOVED:
      return entry(msOf(m.endedAt, nowMs), 'removed', m.id);
    default:
      return undefined;
  }
}

/** Whether an item is, or went through, READY. DELETED is only reached from READY. */
function hasBeenReady(i: Item): boolean {
  return i.state === Item_State.READY || i.state === Item_State.DELETED;
}

/** The entries that `next` adds to `prev` for one item. */
function itemEntries(
  prev: Item | undefined,
  next: Item,
  seesMember: (memberId: string) => boolean,
  nowMs: number,
): ActivityEntry[] {
  const out: ActivityEntry[] = [];
  if (hasBeenReady(next) && !(prev && hasBeenReady(prev))) {
    out.push(entry(msOf(next.readyAt, nowMs), 'sent', next.memberId, next.id));
  }
  const downloadedBefore = new Set(
    prev?.readers
      .filter((r) => r.downloadedAt !== undefined)
      .map((r) => r.memberId),
  );
  for (const reader of next.readers) {
    if (reader.downloadedAt === undefined) {
      continue;
    }
    if (downloadedBefore.has(reader.memberId)) {
      continue;
    }
    // Empty: the owner (Item.Reader).
    const memberId = reader.memberId === '' ? undefined : reader.memberId;
    if (memberId !== undefined && !seesMember(memberId)) {
      continue;
    }
    out.push(
      entry(timestampMs(reader.downloadedAt), 'downloaded', memberId, next.id),
    );
  }
  if (next.state === Item_State.DELETED && prev?.state !== Item_State.DELETED) {
    out.push(
      entry(msOf(next.endedAt, nowMs), 'deleted', next.memberId, next.id),
    );
  }
  return out;
}

/**
 * The log lines that `next` adds to `prev`, for `viewer`, earliest first (lines at the same time
 * keep the order members, items, clipboard, each in the order of the view).
 *
 * It is a diff by member id and item id, so it works on any two views, however many changes lie
 * between them (the stream sends at most one event per clipboard per second). No `prev` is the
 * first sight of the clipboard: there is no history to log. A member or item that is gone from
 * `next` logs nothing, since the API drops ended entries after a while. An item that is first seen
 * already DELETED logs `sent` and `deleted`; one that is first seen CANCELLED or FAILED logs
 * nothing.
 *
 * Times come from the snapshot (`created_at`, `joined_at`, `ended_at`, `ready_at`,
 * `downloaded_at`). `nowMs` stands in for what has none: `new-code` and `closed`, since a
 * `Clipboard` has no time for either, and any entry whose time is missing from a malformed
 * snapshot.
 */
export function activityEntries(
  prev: ClipboardView | undefined,
  next: ClipboardView,
  viewer: ActivityViewer,
  nowMs: number = Date.now(),
): ActivityEntry[] {
  if (prev === undefined) {
    return [];
  }

  const seesMember = (memberId: string): boolean =>
    viewer.role === 'owner' || memberId === viewer.memberId;
  const seesItem = (i: Item): boolean =>
    i.memberId === undefined || seesMember(i.memberId);

  const entries: ActivityEntry[] = [];

  const prevMembers = new Map(prev.clipboard.members.map((m) => [m.id, m]));
  for (const m of next.clipboard.members) {
    if (!seesMember(m.id)) {
      continue;
    }
    if (prevMembers.get(m.id)?.status === m.status) {
      continue;
    }
    const e = memberEntry(m, nowMs);
    if (e) {
      entries.push(e);
    }
  }

  const prevItems = new Map(prev.items.map((i) => [i.id, i]));
  for (const i of next.items) {
    if (!seesItem(i)) {
      continue;
    }
    entries.push(...itemEntries(prevItems.get(i.id), i, seesMember, nowMs));
  }

  // The code belongs to the owner, who hands it out: a member's log has only what involves it.
  // A closed clipboard may arrive as a stub with no code, and a code that goes
  // with the close is not news, so only an open clipboard with a code logs one.
  if (
    viewer.role === 'owner' &&
    next.clipboard.state !== Clipboard_State.CLOSED &&
    next.clipboard.code !== '' &&
    prev.clipboard.code !== next.clipboard.code
  ) {
    entries.push(entry(nowMs, 'new-code'));
  }
  if (
    next.clipboard.state === Clipboard_State.CLOSED &&
    prev.clipboard.state !== Clipboard_State.CLOSED
  ) {
    entries.push(entry(nowMs, 'closed'));
  }

  // Array.prototype.sort is stable, so equal times keep the order found above.
  return entries.sort((a, b) => a.atMs - b.atMs);
}
