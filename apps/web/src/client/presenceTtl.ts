import { durationMs } from '@bufbuild/protobuf/wkt';
import { PRESENCE_TTL } from '@clipboard/config';
import type { Event_Limits } from '@clipboard/proto-gen';

/*
 * The presence TTL (docs/clipboards.md, "Heartbeats"): how long a device stays
 * online after its last heartbeat. The stream's Limits event carries the
 * API's; until the first one arrives, the default from @clipboard/config.
 * Everything that waits on it reads it here, when it starts waiting: the
 * stream's silence check (stream.ts) and the lost-response windows
 * (pending.ts, items/send.ts).
 *
 * The API sends a heartbeat whenever nothing else was sent for a third of
 * it (Event.heartbeat): the heartbeat interval, which tells a stream that
 * lasted from one that ended at once (stream.ts).
 */

/** Heartbeats the API sends per presence TTL of silence (Event.heartbeat). */
const HEARTBEATS_PER_PRESENCE_TTL = 3;

export function presenceTtlMs(limits: Event_Limits | null): number {
  const ttl = limits?.presenceTtl;
  const ms = ttl === undefined ? 0 : durationMs(ttl);
  return Number.isFinite(ms) && ms > 0 ? ms : PRESENCE_TTL;
}

/** The heartbeat interval: `PRESENCE_TTL / 3`, as the stream contract says. */
export function heartbeatMs(limits: Event_Limits | null): number {
  return presenceTtlMs(limits) / HEARTBEATS_PER_PRESENCE_TTL;
}
