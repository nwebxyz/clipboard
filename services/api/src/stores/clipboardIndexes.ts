import type { Clock } from './presence';

/*
 * Who is in which clipboard, for finding them again (docs/clipboards.md and
 * docs/joining.md, "What each store holds"):
 *
 * - The account index: the clipboards a signed-in user is in (owned on the
 *   account, or holding a waiting or joined entry), for the clipboard limit
 *   and the account's clipboards on its streams.
 * - The device index: the clipboards a device has an entry in, for invites
 *   that reach tabs opened later and "Open in another tab".
 *
 * Both are plain sets of clipboard IDs, each entry kept until a time given
 * when it's added (its clipboard's last possible close): they never outlive
 * their clipboards. An entry may still name a clipboard that closed or that
 * the user left; readers check the clipboard itself.
 */

export interface ClipboardIndexStore {
  /**
   * Adds the clipboard to the user's account index, kept until `until`,
   * unless the index already holds `max` other clipboards (null: no limit).
   * True when it's in the index afterwards (a clipboard already in it is
   * always admitted).
   */
  addToAccount(
    userId: string,
    clipboardId: string,
    until: number,
    max: number | null,
  ): Promise<boolean>;
  removeFromAccount(userId: string, clipboardId: string): Promise<void>;
  /** The clipboard IDs in the user's account index. */
  account(userId: string): Promise<string[]>;
  addToDevice(
    deviceId: string,
    clipboardId: string,
    until: number,
  ): Promise<void>;
  removeFromDevice(deviceId: string, clipboardId: string): Promise<void>;
  /** The clipboard IDs in the device's index. */
  device(deviceId: string): Promise<string[]>;
}

/** An in-memory ClipboardIndexStore for unit tests. Never used by a running API. */
export function memoryClipboardIndexStore(
  clock: Clock = Date.now,
): ClipboardIndexStore {
  const sets = new Map<string, Map<string, number>>();
  const liveSet = (key: string) => {
    const set = sets.get(key) ?? new Map<string, number>();
    const now = clock();
    for (const [id, until] of set) {
      if (until <= now) {
        set.delete(id);
      }
    }
    return set;
  };
  const add = (key: string, id: string, until: number, max: number | null) => {
    const set = liveSet(key);
    if (!set.has(id) && max !== null && set.size >= max) {
      return false;
    }
    set.set(id, Math.max(until, set.get(id) ?? 0));
    sets.set(key, set);
    return true;
  };
  const remove = (key: string, id: string) => {
    sets.get(key)?.delete(id);
  };
  const list = (key: string) => [...liveSet(key).keys()];

  return {
    async addToAccount(userId, clipboardId, until, max) {
      return add(`account:${userId}`, clipboardId, until, max);
    },
    async removeFromAccount(userId, clipboardId) {
      remove(`account:${userId}`, clipboardId);
    },
    async account(userId) {
      return list(`account:${userId}`);
    },
    async addToDevice(deviceId, clipboardId, until) {
      add(`device:${deviceId}`, clipboardId, until, null);
    },
    async removeFromDevice(deviceId, clipboardId) {
      remove(`device:${deviceId}`, clipboardId);
    },
    async device(deviceId) {
      return list(`device:${deviceId}`);
    },
  };
}
