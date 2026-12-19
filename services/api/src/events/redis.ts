import type { RedisClientType } from 'redis';
import { log } from '../log';
import type { EventBus } from '../stores/events';

/*
 * The event bus on Redis pub/sub. `subscriber` is a connection of its own (a
 * subscribed connection can't run other commands). Each topic is one Redis
 * channel, `<prefix>:<topic>`, subscribed once per instance however many
 * local streams listen to it; Redis delivers each message once per instance
 * and the instance fans it out.
 *
 * When the subscriber reconnects, node-redis subscribes again, but messages
 * sent while it was away are lost. So every local listener is called once
 * for each of its topics, with an empty message: a stream then rebuilds
 * everything it shows.
 */

interface Channel {
  readonly listeners: Set<(topic: string, message: string) => void>;
  /** Settles once Redis confirms the subscription. */
  readonly ready: Promise<void>;
}

export function redisEventBus(
  publisher: RedisClientType,
  subscriber: RedisClientType,
  prefix = 'ev',
): EventBus {
  const channels = new Map<string, Channel>();
  const channelName = (topic: string) => `${prefix}:${topic}`;

  const dispatch = (topic: string, message: string) => {
    for (const listener of [...(channels.get(topic)?.listeners ?? [])]) {
      try {
        listener(topic, message);
      } catch (err) {
        log.error('event listener failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  };

  // The subscriber was connected before this bus: any `ready` is a reconnect.
  subscriber.on('ready', () => {
    for (const topic of channels.keys()) {
      dispatch(topic, '');
    }
  });

  return {
    async publish(topic, message = '') {
      await publisher.publish(channelName(topic), message);
    },

    async subscribe(wanted, onEvent) {
      const listener = (topic: string, message: string) =>
        onEvent(topic, message);
      const pending: Promise<void>[] = [];
      for (const topic of wanted) {
        let channel = channels.get(topic);
        if (channel === undefined) {
          const ready = subscriber
            .subscribe(channelName(topic), (message: string) =>
              dispatch(topic, message),
            )
            .catch((err: unknown) => {
              // Refused: the next subscriber asks Redis again.
              if (channels.get(topic)?.ready === ready) {
                channels.delete(topic);
              }
              throw err;
            });
          channel = { listeners: new Set(), ready };
          channels.set(topic, channel);
        }
        channel.listeners.add(listener);
        pending.push(channel.ready);
      }

      const unsubscribe = async () => {
        const leaving: string[] = [];
        for (const topic of wanted) {
          const channel = channels.get(topic);
          if (channel === undefined || !channel.listeners.delete(listener)) {
            continue;
          }
          if (channel.listeners.size === 0) {
            channels.delete(topic);
            leaving.push(channelName(topic));
          }
        }
        if (leaving.length > 0) {
          await subscriber.unsubscribe(leaving);
        }
      };
      try {
        await Promise.all(pending);
      } catch (err) {
        await unsubscribe().catch(() => undefined);
        throw err;
      }
      return unsubscribe;
    },
  };
}
