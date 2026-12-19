import { create } from '@bufbuild/protobuf';
import {
  type Device,
  type DeviceRecord,
  type NearbyDevice,
  NearbyDeviceSchema,
} from '@clipboard/proto-gen';
import type { PresenceStore } from '../../stores/presence';
import { toDevice } from '../device/view';

/*
 * The two lists of a presence event (docs/devices.md, "Presence"), built
 * fresh for each stream: no two viewers see the same one.
 */

/**
 * "On this network": the IP group's devices, newest opened first, one per
 * device (from its newest stream), without `exclude`, at most `max`. A device
 * keeps its place until its streams close, so a crowded network's list
 * doesn't reshuffle.
 */
export async function buildNearby(
  presence: PresenceStore,
  ipGroup: string,
  exclude: ReadonlySet<string>,
  max: number,
): Promise<NearbyDevice[]> {
  const seen = new Set<string>();
  const nearby: NearbyDevice[] = [];
  let cursor: number | undefined = 0;
  while (cursor !== undefined && nearby.length < max) {
    const page = await presence.listIp(ipGroup, cursor, max * 2);
    for (const record of page.records) {
      if (exclude.has(record.deviceId) || seen.has(record.deviceId)) {
        continue;
      }
      seen.add(record.deviceId);
      nearby.push(
        create(NearbyDeviceSchema, {
          id: record.deviceId,
          ...(record.info === undefined ? {} : { info: record.info }),
        }),
      );
      if (nearby.length === max) {
        break;
      }
    }
    cursor = page.next;
  }
  return nearby;
}

/** "My devices": the records' order, each online when it has a live stream. */
export async function buildMyDevices(
  presence: PresenceStore,
  records: readonly DeviceRecord[],
): Promise<Device[]> {
  const online = await presence.onlineDevices(records.map((r) => r.id));
  return records.map((r) => toDevice(r, online.has(r.id)));
}
