import { clone, equals, fromBinary, toBinary } from '@bufbuild/protobuf';
import { timestampFromMs, timestampMs } from '@bufbuild/protobuf/wkt';
import {
  Clipboard_State,
  type ClipboardRecord,
  ClipboardRecordSchema,
  type MemberRecord,
  MemberRecordSchema,
} from '@clipboard/proto-gen';
import type { Clock } from './presence';

/*
 * Clipboards (docs/clipboards.md, docs/joining.md): each one's
 * ClipboardRecord, its member entries (a hash per clipboard) and the
 * close-time index the close sweep reads. The store keeps the three in step:
 *
 * - An open clipboard is in the close-time index at its close time (the
 *   sooner of idle_expires_at and max_expires_at), and its record and member
 *   hash expire `graceMs` after it (a safety net: the sweep closes it on
 *   time).
 * - A closed one's record and member hash expire `graceMs` after closed_at, so
 *   a tab that reconnects meanwhile learns why. It stays in the index, due at
 *   that same time, until `unindex`: whoever closed it takes it off once its
 *   items are gone, and the sweep finishes that when they couldn't.
 * - Every write moves updated_at forward, at least by a millisecond: the
 *   record's bytes are the version a compare-and-set checks.
 */

/** A clipboard as stored: its record and its member entries, in no order. */
export interface StoredClipboard {
  record: ClipboardRecord;
  members: MemberRecord[];
}

export interface ClipboardStore {
  /** Writes a new clipboard with no members. False when its ID is taken. */
  create(record: ClipboardRecord): Promise<boolean>;
  /** The clipboard, open or closed, until its record expires. */
  get(id: string): Promise<StoredClipboard | undefined>;
  /** The ones of `ids` that exist, by ID. */
  getMany(ids: readonly string[]): Promise<Map<string, StoredClipboard>>;
  /**
   * Changes a clipboard: `change` edits a copy (its record, and its members,
   * which it may add to, edit or remove from) and returns what the caller
   * wants back. The write is a compare-and-set: when another write got in
   * first, `change` runs again on the new state, so it must have no side
   * effects. An error it throws leaves the clipboard as it was. When it
   * changes nothing, nothing is written. Undefined when the clipboard is gone.
   */
  update<T>(
    id: string,
    change: (clipboard: StoredClipboard, now: number) => T,
  ): Promise<{ clipboard: StoredClipboard; result: T } | undefined>;
  /**
   * Clipboards due by `now`, from the close-time index: open ones to close, and
   * closed or expired ones nobody cleaned up after. At most `limit`, soonest first.
   */
  due(now: number, limit: number): Promise<string[]>;
  /** Takes an ID off the close-time index: nothing of it is left to clean up. */
  unindex(id: string): Promise<void>;
}

/** How long a clipboard's record and member hash live, and its close-time index score. */
export interface Lifetime {
  /** When the record and member hash expire, in ms. */
  readonly expiresAt: number;
  /** Its place in the close-time index, in ms. */
  readonly dueAt: number;
}

/** The lifetime the store gives a record (see the top of this file). */
export function lifetimeOf(
  record: ClipboardRecord,
  graceMs: number,
  now: number,
): Lifetime {
  if (record.state === Clipboard_State.CLOSED) {
    const closedAt = record.closedAt ? timestampMs(record.closedAt) : now;
    return { expiresAt: closedAt + graceMs, dueAt: closedAt + graceMs };
  }
  const closeAt = closeTimeOf(record);
  return { expiresAt: closeAt + graceMs, dueAt: closeAt };
}

/** When an open clipboard closes if nothing happens: the sooner of its two expiries. */
export function closeTimeOf(record: ClipboardRecord): number {
  const max = record.maxExpiresAt
    ? timestampMs(record.maxExpiresAt)
    : Number.MAX_SAFE_INTEGER;
  const idle = record.idleExpiresAt ? timestampMs(record.idleExpiresAt) : max;
  return Math.min(idle, max);
}

/** What `change` did to a clipboard: what a store writes. */
export interface ClipboardDiff {
  readonly record: ClipboardRecord;
  /** Members added or changed. */
  readonly put: MemberRecord[];
  /** IDs of members removed. */
  readonly removed: string[];
}

/**
 * Runs `change` on a copy of `before` and works out what it changed, with
 * updated_at moved forward. Undefined when it changed nothing.
 */
export function applyChange<T>(
  before: StoredClipboard,
  change: (clipboard: StoredClipboard, now: number) => T,
  now: number,
): { after: StoredClipboard; diff: ClipboardDiff | undefined; result: T } {
  const after = copyClipboard(before);
  const result = change(after, now);
  const old = new Map(before.members.map((m) => [m.id, m]));
  const put = after.members.filter((m) => {
    const was = old.get(m.id);
    return was === undefined || !equals(MemberRecordSchema, was, m);
  });
  const kept = new Set(after.members.map((m) => m.id));
  const removed = before.members.map((m) => m.id).filter((id) => !kept.has(id));
  const recordChanged = !equals(
    ClipboardRecordSchema,
    before.record,
    after.record,
  );
  if (!recordChanged && put.length === 0 && removed.length === 0) {
    return { after: before, diff: undefined, result };
  }
  const previous = before.record.updatedAt
    ? timestampMs(before.record.updatedAt)
    : 0;
  after.record.updatedAt = timestampFromMs(Math.max(now, previous + 1));
  return { after, diff: { record: after.record, put, removed }, result };
}

export function copyClipboard(clipboard: StoredClipboard): StoredClipboard {
  return {
    record: clone(ClipboardRecordSchema, clipboard.record),
    members: clipboard.members.map((m) => clone(MemberRecordSchema, m)),
  };
}

/** An in-memory ClipboardStore for unit tests. Never used by a running API. */
export function memoryClipboardStore(options: {
  graceMs: number;
  clock?: Clock;
}): ClipboardStore {
  const clock = options.clock ?? Date.now;
  const stored = new Map<
    string,
    { record: Uint8Array; members: Map<string, Uint8Array>; expiresAt: number }
  >();
  const closing = new Map<string, number>();

  const live = (id: string) => {
    const entry = stored.get(id);
    if (entry === undefined) {
      return undefined;
    }
    if (entry.expiresAt <= clock()) {
      stored.delete(id);
      return undefined;
    }
    return entry;
  };
  const read = (id: string): StoredClipboard | undefined => {
    const entry = live(id);
    if (entry === undefined) {
      return undefined;
    }
    return copyClipboard({
      record: decodeRecord(entry.record),
      members: [...entry.members.values()].map(decodeMember),
    });
  };
  const index = (id: string, record: ClipboardRecord, now: number) => {
    const { dueAt, expiresAt } = lifetimeOf(record, options.graceMs, now);
    closing.set(id, dueAt);
    return expiresAt;
  };

  return {
    async create(record) {
      if (live(record.id) !== undefined) {
        return false;
      }
      const now = clock();
      stored.set(record.id, {
        record: toBinary(ClipboardRecordSchema, record),
        members: new Map(),
        expiresAt: index(record.id, record, now),
      });
      return true;
    },
    async get(id) {
      return read(id);
    },
    async getMany(ids) {
      const found = new Map<string, StoredClipboard>();
      for (const id of ids) {
        const clipboard = read(id);
        if (clipboard !== undefined) {
          found.set(id, clipboard);
        }
      }
      return found;
    },
    async update(id, change) {
      const before = read(id);
      if (before === undefined) {
        return undefined;
      }
      const now = clock();
      const { after, diff, result } = applyChange(before, change, now);
      if (diff !== undefined) {
        const entry = stored.get(id)!;
        entry.record = toBinary(ClipboardRecordSchema, diff.record);
        for (const m of diff.put) {
          entry.members.set(m.id, toBinary(MemberRecordSchema, m));
        }
        for (const memberId of diff.removed) {
          entry.members.delete(memberId);
        }
        entry.expiresAt = index(id, diff.record, now);
      }
      return { clipboard: copyClipboard(after), result };
    },
    async due(now, limit) {
      return [...closing.entries()]
        .filter(([, at]) => at <= now)
        .sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1))
        .slice(0, limit)
        .map(([id]) => id);
    },
    async unindex(id) {
      closing.delete(id);
    },
  };
}

function decodeRecord(bytes: Uint8Array): ClipboardRecord {
  return fromBinary(ClipboardRecordSchema, bytes);
}

function decodeMember(bytes: Uint8Array): MemberRecord {
  return fromBinary(MemberRecordSchema, bytes);
}
