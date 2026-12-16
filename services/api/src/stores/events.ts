/*
 * Events between API instances (docs/devices.md, "Presence"): an empty
 * "something under this topic changed" message. Each stream that hears one
 * builds its own fresh snapshot, because no two viewers see the same one.
 */

export interface EventBus {
  publish(topic: string): Promise<void>;
  /**
   * Calls `onEvent(topic)` for each message on any of `topics`, from any
   * instance. Resolves once subscribed, with the function that unsubscribes.
   */
  subscribe(
    topics: readonly string[],
    onEvent: (topic: string) => void,
  ): Promise<() => Promise<void>>;
}

/** The presence topics: one per IP group, one per signed-in user. */
export const topics = {
  ip: (ipGroup: string) => `presence:ip:${ipGroup}`,
  user: (userId: string) => `presence:user:${userId}`,
};

/** An in-process EventBus for unit tests. Never used by a running API. */
export function memoryEventBus(): EventBus {
  const listeners = new Map<string, Set<(topic: string) => void>>();
  return {
    async publish(topic) {
      for (const listener of [...(listeners.get(topic) ?? [])]) {
        queueMicrotask(() => listener(topic));
      }
    },
    async subscribe(wanted, onEvent) {
      const listener = (topic: string) => onEvent(topic);
      for (const topic of wanted) {
        let set = listeners.get(topic);
        if (set === undefined) listeners.set(topic, (set = new Set()));
        set.add(listener);
      }
      return async () => {
        for (const topic of wanted) {
          const set = listeners.get(topic);
          set?.delete(listener);
          if (set?.size === 0) listeners.delete(topic);
        }
      };
    },
  };
}
