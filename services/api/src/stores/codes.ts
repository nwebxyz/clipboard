import { clone, create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import {
  type ClipboardCodeRecord,
  ClipboardCodeRecordSchema,
} from '@clipboard/proto-gen';
import type { Clock } from './presence';

/*
 * Clipboard codes (docs/clipboards.md, transfer-protocol.md "The clipboard
 * code"): one ClipboardCodeRecord per code, in use by a clipboard or cooling
 * down as a tombstone. A code is never given to another clipboard while
 * either: claiming one is atomic. An in-use record carries a TTL too, past its
 * clipboard's last possible close plus the cool-down, so a code whose
 * clipboard vanished without closing still cools down before it's reused.
 */

export interface CodeStore {
  /**
   * Takes `code` for `clipboardId`, kept until `keepUntil` at the latest,
   * unless it's in use or cooling down. True when it's taken.
   */
  claim(code: string, clipboardId: string, keepUntil: number): Promise<boolean>;
  get(code: string): Promise<ClipboardCodeRecord | undefined>;
  /**
   * The code starts cooling down until `until`, if it still belongs to
   * `clipboardId`: a tombstone, which keeps the code only.
   */
  retire(code: string, clipboardId: string, until: number): Promise<void>;
  /** Frees a code `clipboardId` claimed but never showed anyone. */
  release(code: string, clipboardId: string): Promise<void>;
}

/** A new in-use record. */
export function claimedCode(
  code: string,
  clipboardId: string,
  now: number,
): ClipboardCodeRecord {
  return create(ClipboardCodeRecordSchema, {
    code,
    clipboardId,
    createdAt: timestampFromMs(now),
  });
}

/** The tombstone an in-use record becomes. */
export function tombstoneOf(
  record: ClipboardCodeRecord,
  until: number,
): ClipboardCodeRecord {
  return create(ClipboardCodeRecordSchema, {
    code: record.code,
    ...(record.createdAt === undefined ? {} : { createdAt: record.createdAt }),
    expiresAt: timestampFromMs(until),
  });
}

/** An in-memory CodeStore for unit tests. Never used by a running API. */
export function memoryCodeStore(clock: Clock = Date.now): CodeStore {
  const codes = new Map<
    string,
    { record: ClipboardCodeRecord; expiresAt: number }
  >();
  const live = (code: string) => {
    const entry = codes.get(code);
    if (entry !== undefined && entry.expiresAt <= clock()) {
      codes.delete(code);
      return undefined;
    }
    return entry;
  };
  const owned = (code: string, clipboardId: string) => {
    const entry = live(code);
    return entry?.record.clipboardId === clipboardId ? entry : undefined;
  };

  return {
    async claim(code, clipboardId, keepUntil) {
      if (live(code) !== undefined) {
        return false;
      }
      codes.set(code, {
        record: claimedCode(code, clipboardId, clock()),
        expiresAt: keepUntil,
      });
      return true;
    },
    async get(code) {
      const entry = live(code);
      return entry && clone(ClipboardCodeRecordSchema, entry.record);
    },
    async retire(code, clipboardId, until) {
      const entry = owned(code, clipboardId);
      if (entry === undefined) {
        return;
      }
      codes.set(code, {
        record: tombstoneOf(entry.record, until),
        expiresAt: until,
      });
    },
    async release(code, clipboardId) {
      if (owned(code, clipboardId) !== undefined) {
        codes.delete(code);
      }
    },
  };
}
