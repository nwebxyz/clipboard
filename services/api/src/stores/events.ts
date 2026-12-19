/*
 * Events between API instances: "something under this topic changed". A
 * presence event (docs/devices.md, "Presence") has an empty message; a
 * clipboard event (docs/clipboards.md) carries the clipboard's ID, and an
 * item event (docs/items.md), on the same topics, the clipboard's and the
 * item's. Each stream that hears one builds its own fresh snapshot, because
 * no two viewers see the same one.
 */

export interface EventBus {
  /** Sends `message` (default empty) to every subscriber of `topic`. */
  publish(topic: string, message?: string): Promise<void>;
  /**
   * Calls `onEvent(topic, message)` for each message on any of `topics`, from
   * any instance. Resolves once subscribed, with the function that
   * unsubscribes. A bus that may have lost messages (a reconnect) calls it
   * with an empty message: something under the topic may have changed.
   */
  subscribe(
    topics: readonly string[],
    onEvent: (topic: string, message: string) => void,
  ): Promise<() => Promise<void>>;
}

export const topics = {
  /** Presence on an IP group. */
  ip: (ipGroup: string) => `presence:ip:${ipGroup}`,
  /** The account's devices: a stream that hears it reads them again. */
  user: (userId: string) => `presence:user:${userId}`,
  /** A clipboard the device's tabs may see changed, or an item in it; the message is its ID, or `itemMessage`. */
  clipboardDevice: (deviceId: string) => `clipboard:device:${deviceId}`,
  /** A clipboard on the user's account changed; the message is its ID. */
  clipboardUser: (userId: string) => `clipboard:user:${userId}`,
};

/** The message for an item that changed: both IDs, so a clipboard's own message is never mistaken for one. */
export const itemMessage = (clipboardId: string, itemId: string): string =>
  `${clipboardId}/${itemId}`;

/** The IDs in an `itemMessage`, or undefined when the message isn't one. */
export function itemOf(
  message: string,
): { clipboardId: string; itemId: string } | undefined {
  const [clipboardId, itemId, ...rest] = message.split('/');
  if (!clipboardId || !itemId || rest.length > 0) {
    return undefined;
  }
  return { clipboardId, itemId };
}

/** An in-process EventBus for unit tests. Never used by a running API. */
export function memoryEventBus(): EventBus {
  const listeners = new Map<
    string,
    Set<(topic: string, message: string) => void>
  >();
  return {
    async publish(topic, message = '') {
      for (const listener of [...(listeners.get(topic) ?? [])]) {
        queueMicrotask(() => listener(topic, message));
      }
    },
    async subscribe(wanted, onEvent) {
      const listener = (topic: string, message: string) =>
        onEvent(topic, message);
      for (const topic of wanted) {
        let set = listeners.get(topic);
        if (set === undefined) {
          listeners.set(topic, (set = new Set()));
        }
        set.add(listener);
      }
      return async () => {
        for (const topic of wanted) {
          const set = listeners.get(topic);
          set?.delete(listener);
          if (set?.size === 0) {
            listeners.delete(topic);
          }
        }
      };
    },
  };
}
