import { clone } from '@bufbuild/protobuf';
import { timestampFromMs, timestampMs } from '@bufbuild/protobuf/wkt';
import {
  type PresenceRecord,
  PresenceRecordSchema,
} from '@clipboard/proto-gen';

/*
 * Presence (docs/devices.md): one PresenceRecord per open Subscribe stream,
 * expiring PRESENCE_TTL after its last refresh, and three indexes of stream
 * IDs that leave with their records: per IP group by expiry (the
 * STREAM_MAX_PER_IP cap), per IP group by open time (which devices "On this
 * network" lists), per device by expiry (lookups only, not a cap).
 */

/** Milliseconds since the epoch. Tests pass their own. */
export type Clock = () => number;

export interface PresenceStore {
  /**
   * Writes the record, expiring at its `expires_at`, and indexes it, unless
   * its IP group (`public_ip`) already has `maxPerIp` live streams.
   */
  open(record: PresenceRecord, maxPerIp: number): Promise<'opened' | 'limit'>;
  /** Moves `expires_at` to now + `ttlMs` (and `updated_at` to now). Undefined when the record is gone. */
  refresh(streamId: string, ttlMs: number): Promise<PresenceRecord | undefined>;
  /** Changes the record in place, keeping its expiry; a concurrent change is never lost. Undefined when gone. */
  update(
    streamId: string,
    change: (record: PresenceRecord) => void,
  ): Promise<PresenceRecord | undefined>;
  /** Deletes the record and its index entries. Returns it, or undefined when it was gone. */
  remove(streamId: string): Promise<PresenceRecord | undefined>;
  get(streamId: string): Promise<PresenceRecord | undefined>;
  /**
   * Live records on the IP group, newest `created_at` first: up to `count`
   * index entries from `cursor` (expired or removed ones are skipped, so a
   * page can hold fewer). `next` is the cursor of the next page, if any.
   */
  listIp(
    ipGroup: string,
    cursor: number,
    count: number,
  ): Promise<{ records: PresenceRecord[]; next?: number }>;
  /** The device's live records. */
  listDevice(deviceId: string): Promise<PresenceRecord[]>;
  /** Which of `deviceIds` have at least one live record. */
  onlineDevices(deviceIds: readonly string[]): Promise<Set<string>>;
  /** Which of `streamIds` have a live record: an owner or member tab that's active. */
  liveStreams(streamIds: readonly string[]): Promise<Set<string>>;
}

/** An in-memory PresenceStore for unit tests. Never used by a running API. */
export function memoryPresenceStore(clock: Clock = Date.now): PresenceStore {
  const records = new Map<string, PresenceRecord>();
  const copy = (record: PresenceRecord) => clone(PresenceRecordSchema, record);
  const live = (record: PresenceRecord | undefined) =>
    record !== undefined &&
    record.expiresAt !== undefined &&
    timestampMs(record.expiresAt) > clock();
  const liveRecord = (streamId: string) => {
    const record = records.get(streamId);
    return live(record) ? record : undefined;
  };
  const liveRecords = () => [...records.values()].filter((r) => live(r));

  return {
    async open(record, maxPerIp) {
      const onIp = liveRecords().filter((r) => r.publicIp === record.publicIp);
      if (onIp.length >= maxPerIp) {
        return 'limit';
      }
      records.set(record.streamId, copy(record));
      return 'opened';
    },
    async refresh(streamId, ttlMs) {
      const record = liveRecord(streamId);
      if (record === undefined) {
        return undefined;
      }
      const now = clock();
      record.expiresAt = timestampFromMs(now + ttlMs);
      record.updatedAt = timestampFromMs(now);
      return copy(record);
    },
    async update(streamId, change) {
      const record = liveRecord(streamId);
      if (record === undefined) {
        return undefined;
      }
      const changed = copy(record);
      change(changed);
      records.set(streamId, copy(changed));
      return changed;
    },
    async remove(streamId) {
      const record = liveRecord(streamId);
      records.delete(streamId);
      return record && copy(record);
    },
    async get(streamId) {
      const record = liveRecord(streamId);
      return record && copy(record);
    },
    async listIp(ipGroup, cursor, count) {
      // Like the Redis index: every entry not yet removed, newest first.
      const entries = [...records.values()]
        .filter((r) => r.publicIp === ipGroup)
        .sort(
          (a, b) =>
            timestampMs(b.createdAt!) - timestampMs(a.createdAt!) ||
            (a.streamId < b.streamId ? 1 : -1),
        );
      const page = entries.slice(cursor, cursor + count);
      return {
        records: page.filter((r) => live(r)).map(copy),
        ...(page.length === count ? { next: cursor + count } : {}),
      };
    },
    async listDevice(deviceId) {
      return liveRecords()
        .filter((r) => r.deviceId === deviceId)
        .map(copy);
    },
    async onlineDevices(deviceIds) {
      const wanted = new Set(deviceIds);
      return new Set(
        liveRecords()
          .map((r) => r.deviceId)
          .filter((id) => wanted.has(id)),
      );
    },
    async liveStreams(streamIds) {
      return new Set(streamIds.filter((id) => liveRecord(id) !== undefined));
    },
  };
}
