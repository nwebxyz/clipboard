import type { DeviceInfo, DeviceRecord } from '@clipboard/proto-gen';

/*
 * Registered devices (device.v1.DeviceRecord), signed-in users only: a device
 * is written here by CreateDevice after a login, never for an anonymous
 * caller. See docs/devices.md.
 */
export interface DeviceStore {
  get(id: string): Promise<DeviceRecord | undefined>;
  /** The account's devices, oldest `created_at` first. */
  listByUser(userId: string): Promise<DeviceRecord[]>;
  countByUser(userId: string): Promise<number>;
  /**
   * Inserts the record. When its ID is already stored (a parallel call won),
   * returns the stored record instead, with `created: false`.
   */
  create(
    record: DeviceRecord,
  ): Promise<{ created: boolean; record: DeviceRecord }>;
  /**
   * Sets the stored type, OS and client from `info`, and `updated_at`, when
   * any of them differs. Never the name: the stored name wins. Undefined when
   * there's no such device.
   */
  refreshInfo(
    id: string,
    info: DeviceInfo,
    at: Date,
  ): Promise<DeviceRecord | undefined>;
  /** Renames the device if it's `userId`'s, setting `updated_at`. */
  rename(
    userId: string,
    id: string,
    name: string,
    at: Date,
  ): Promise<DeviceRecord | undefined>;
  /** Deletes the device if it's `userId`'s. False when it isn't. */
  remove(userId: string, id: string): Promise<boolean>;
  /** Sets `last_seen_at` only: being seen isn't a change to the device. */
  touchLastSeen(id: string, at: Date): Promise<void>;
}
