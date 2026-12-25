import { create, equals, type MessageInitShape } from '@bufbuild/protobuf';
import { timestampFromMs, timestampMs } from '@bufbuild/protobuf/wkt';
import {
  type AnswerPingRequest,
  type AnswerPingResponse,
  AnswerPingResponseSchema,
  type Clipboard,
  type DeviceInfo,
  type DeviceRecord,
  type Event,
  EventSchema,
  type PresenceEvent,
  PresenceEventSchema,
  PresenceRecordSchema,
  type PublicStreamService,
  StreamError_Reason,
  type SubscribeRequest,
} from '@clipboard/proto-gen';
import {
  Code,
  type HandlerContext,
  type ServiceImpl,
} from '@connectrpc/connect';
import type { PublicCaller } from '../../auth/caller';
import { PublicHandler } from '../../auth/handlers';
import { invalidArgument, streamError } from '../../errors';
import { errorName, log } from '../../log';
import { itemOf, topics } from '../../stores/events';
import type { ServiceDeps } from '..';
import { ClipboardDomain } from '../clipboard/domain';
import { registeredDevice } from '../device/check';
import type { Tab } from '../clipboard/views';
import { checkedInfo } from '../device/validate';
import { ClipboardFeed } from './clipboards';
import { ItemFeed } from './items';
import { limitsFor } from './limits';
import { buildMyDevices, buildNearby } from './snapshot';
import { isStreamId, newStreamId } from './streamId';

/*
 * The one live stream per tab (docs/devices.md, "Presence";
 * docs/clipboards.md, "One stream per tab"). While it's open the device is
 * online and the tab's clipboards have an active owner: one PresenceRecord
 * per stream, refreshed every third of PRESENCE_TTL. It sends Connected,
 * Limits, a presence snapshot and every clipboard the tab sees, each followed
 * by its items, then each new presence snapshot, clipboard and item state, and
 * a heartbeat when nothing else was sent.
 *
 * The connection closing isn't enough to know the tab went: a host may never
 * say so. So a tab that answers pings is asked every STREAM_PING_INTERVAL,
 * and the stream ends when the last ping is unanswered as the next is due.
 */

/** What one open stream knows about itself. */
interface OpenStream {
  readonly id: string;
  readonly caller: PublicCaller;
  readonly ipGroup: string;
  /** The caller's device, when it's registered to the caller's account. */
  readonly registered: DeviceRecord | undefined;
  /** What the stream listens to: its IP group, and its account when signed in. */
  readonly listen: readonly string[];
  /** What opening it changed: `listen`, and a reconnect's previous IP group. */
  readonly announce: readonly string[];
}

export class Public_Stream
  extends PublicHandler
  implements ServiceImpl<typeof PublicStreamService>
{
  private readonly clipboards: ClipboardDomain;

  constructor(private readonly deps: ServiceDeps) {
    super();
    this.clipboards = new ClipboardDomain(deps);
  }

  async *subscribe(
    request: SubscribeRequest,
    ctx: HandlerContext,
  ): AsyncGenerator<Event> {
    const caller = this.caller(ctx);
    const info = checkedInfo(request.info);
    const maxClipboards = this.deps.config.tiers[caller.tier].maxClipboards;
    if (maxClipboards !== null && request.clipboardIds.length > maxClipboards) {
      throw invalidArgument('Too many clipboards for this account.');
    }

    const stream = await this.open(
      caller,
      info,
      registeredDevice(ctx),
      request.previousStreamId,
    );
    let finished!: () => void;
    this.deps.streams.track(
      new Promise<void>((resolve) => (finished = resolve)),
    );
    const { presence, events, config } = this.deps;
    const tick = config.presence.ttl / 3;
    const interval = config.streams.eventInterval;
    const { pingInterval } = config.streams;
    const wake = new Wakeup(ctx.signal);
    const tab: Tab = {
      streamId: stream.id,
      deviceId: caller.device.id,
      userId: caller.user?.id,
    };
    const feed = new ClipboardFeed(this.clipboards, tab, caller);
    const items = new ItemFeed(this.clipboards, tab);
    const clipboardTopics = new Set(feed.topics);
    /** Something changed since the last snapshot was built. */
    let dirty = false;
    /** The account's devices changed: re-read them from the database. */
    let staleMine = false;
    let unsubscribe: (() => Promise<void>) | undefined;
    try {
      // Listen before telling anyone and before the first snapshot, so no
      // change in between is missed.
      unsubscribe = await events.subscribe(
        [...stream.listen, ...clipboardTopics],
        (topic, message) => {
          if (clipboardTopics.has(topic)) {
            const item = itemOf(message);
            if (item !== undefined) {
              items.heard(item.clipboardId, item.itemId);
            } else {
              feed.heard(message);
            }
            if (message === '') {
              items.resync();
            }
          } else {
            dirty = true;
            if (topic !== topics.ip(stream.ipGroup)) {
              staleMine = true;
            }
          }
          wake.notify();
        },
      );
      await Promise.all(stream.announce.map((t) => events.publish(t)));
      if (
        request.previousStreamId !== undefined &&
        isStreamId(request.previousStreamId)
      ) {
        await feed.takeOver(request.previousStreamId, request.clipboardIds);
      }

      yield event({ case: 'connected', value: { streamId: stream.id } });
      yield event({ case: 'limits', value: limitsFor(config, caller) });
      dirty = staleMine = false;
      let myDevices = await this.readMyDevices(stream);
      let last = await this.snapshot(stream, myDevices);
      // Times are taken before each yield: a slow reader doesn't move them.
      let lastBuildAt = Date.now();
      let lastSentAt = lastBuildAt;
      let refreshAt = lastBuildAt + tick;
      let pings = 0;
      let pingAt = request.answersPings ? lastBuildAt + pingInterval : Infinity;
      /**
       * Refreshes the presence record when it's time. False when it's gone:
       * the same tab reconnected, or it expired while this instance stalled.
       * Either way this stream is over.
       */
      const stillOnline = async (): Promise<boolean> => {
        if (Date.now() < refreshAt) {
          return true;
        }
        if (
          (await presence.refresh(stream.id, config.presence.ttl)) === undefined
        ) {
          return false;
        }
        refreshAt = Date.now() + tick;
        // Rebuild from the index at least this often: a device whose
        // instance died drops out once its record expires, and so does an
        // owner or member whose stream ended.
        dirty = true;
        feed.markAll();
        return true;
      };
      yield event({ case: 'presence', value: last });
      const first = await feed.first(request.clipboardIds);
      // Many items take a slow tab longer than PRESENCE_TTL, so the record is
      // refreshed between them too.
      for await (const sent of withItems(first, items)) {
        lastSentAt = Date.now();
        yield sent;
        if (!(await stillOnline())) {
          return;
        }
      }

      while (!ctx.signal.aborted) {
        const buildAt = Math.max(lastBuildAt + interval, Date.now());
        await wake.until(
          Math.min(
            refreshAt,
            pingAt,
            lastSentAt + tick,
            dirty ? buildAt : Infinity,
            feed.dueAt,
            items.dueAt,
          ),
        );
        if (ctx.signal.aborted) {
          break;
        }

        if (!(await stillOnline())) {
          return;
        }

        if (Date.now() >= pingAt) {
          // The answer may have reached another instance: it's in the record.
          const answered = (await presence.get(stream.id))?.answeredPing ?? 0;
          if (answered < pings) {
            return;
          }
          pings++;
          lastSentAt = Date.now();
          yield event({ case: 'ping', value: { number: pings } });
          // From when a slow tab took it in: it has the whole interval to answer.
          pingAt = Date.now() + pingInterval;
        }

        if (dirty && Date.now() >= lastBuildAt + interval) {
          dirty = false;
          if (staleMine) {
            staleMine = false;
            myDevices = await this.readMyDevices(stream);
          }
          const next = await this.snapshot(stream, myDevices);
          lastBuildAt = Date.now();
          if (!equals(PresenceEventSchema, next, last)) {
            last = next;
            lastSentAt = Date.now();
            yield event({ case: 'presence', value: next });
          }
        }

        if (Date.now() >= feed.dueAt) {
          for await (const sent of withItems(await feed.build(), items)) {
            lastSentAt = Date.now();
            yield sent;
            if (!(await stillOnline())) {
              return;
            }
          }
        }

        // After the clipboards: a closed one has no more item events.
        if (Date.now() >= items.dueAt) {
          const changed = await items.build();
          if (changed === 'restart') {
            return;
          }
          for (const item of changed) {
            lastSentAt = Date.now();
            yield event({ case: 'item', value: item });
            if (!(await stillOnline())) {
              return;
            }
          }
        }

        if (Date.now() >= lastSentAt + tick) {
          lastSentAt = Date.now();
          yield event({ case: 'heartbeat', value: {} });
        }
      }
    } finally {
      wake.dispose();
      await this.close(stream, unsubscribe);
      finished();
    }
  }

  async answerPing(
    request: AnswerPingRequest,
    ctx: HandlerContext,
  ): Promise<AnswerPingResponse> {
    const { streamId } = await this.clipboards.stream(
      this.caller(ctx),
      request.streamId,
    );
    await this.deps.presence.update(streamId, (record) => {
      record.answeredPing = Math.max(record.answeredPing, request.number);
    });
    return create(AnswerPingResponseSchema);
  }

  /** Writes the stream's record (or refuses at the IP's cap) and returns it. */
  private async open(
    caller: PublicCaller,
    info: DeviceInfo,
    registered: DeviceRecord | undefined,
    previousStreamId: string | undefined,
  ): Promise<OpenStream> {
    const { presence, config } = this.deps;
    const now = Date.now();

    // A registered device shows the name stored with it.
    let shown = info;
    if (registered !== undefined && this.deps.devices !== null) {
      const at = new Date(now);
      const refreshed = await this.deps.devices.refreshInfo(
        registered.id,
        info,
        at,
      );
      await this.deps.devices.touchLastSeen(registered.id, at);
      shown = refreshed?.info ?? registered.info ?? info;
    }

    // The same tab reconnecting: its old record goes first, so it doesn't
    // count against the cap. Anything that isn't one of this device's streams
    // is ignored, so the answer never says whether a stream exists.
    let previousGroup: string | undefined;
    // The tab keeps its place in "On this network": others see no change if
    // it's back within PRESENCE_TTL.
    let openedAt = now;
    if (previousStreamId !== undefined && isStreamId(previousStreamId)) {
      const previous = await presence.get(previousStreamId);
      if (previous?.deviceId === caller.device.id) {
        await presence.remove(previousStreamId);
        previousGroup = previous.publicIp;
        if (previous.publicIp === caller.ipGroup && previous.createdAt) {
          openedAt = timestampMs(previous.createdAt);
        }
      }
    }

    const id = newStreamId();
    const opened = await presence.open(
      create(PresenceRecordSchema, {
        streamId: id,
        deviceId: caller.device.id,
        info: shown,
        publicIp: caller.ipGroup,
        ...(caller.user === undefined ? {} : { userId: caller.user.id }),
        createdAt: timestampFromMs(openedAt),
        updatedAt: timestampFromMs(now),
        expiresAt: timestampFromMs(now + config.presence.ttl),
      }),
      config.presence.streamMaxPerIp,
    );
    if (opened === 'limit') {
      throw streamError(
        Code.ResourceExhausted,
        StreamError_Reason.STREAM_LIMIT,
        'Too many open streams on this network.',
      );
    }
    const listen = [
      topics.ip(caller.ipGroup),
      ...(caller.user === undefined ? [] : [topics.user(caller.user.id)]),
    ];
    return {
      id,
      caller,
      ipGroup: caller.ipGroup,
      registered,
      listen,
      announce: [
        ...listen,
        ...(previousGroup === undefined || previousGroup === caller.ipGroup
          ? []
          : [topics.ip(previousGroup)]),
      ],
    };
  }

  /** The account's registered devices, from the database. */
  private async readMyDevices(stream: OpenStream): Promise<DeviceRecord[]> {
    const user = stream.caller.user;
    if (user === undefined || this.deps.devices === null) {
      return [];
    }
    return this.deps.devices.listByUser(user.id);
  }

  private async snapshot(
    stream: OpenStream,
    myDevices: readonly DeviceRecord[],
  ): Promise<PresenceEvent> {
    const exclude = new Set([
      stream.caller.device.id,
      ...myDevices.map((d) => d.id),
    ]);
    const [nearby, mine] = await Promise.all([
      buildNearby(
        this.deps.presence,
        stream.ipGroup,
        exclude,
        this.deps.config.presence.maxNearby,
      ),
      buildMyDevices(this.deps.presence, myDevices),
    ]);
    return create(PresenceEventSchema, { nearby, myDevices: mine });
  }

  /** Whatever ended the stream: its record goes, and the network hears. Never throws. */
  private async close(
    stream: OpenStream,
    unsubscribe: (() => Promise<void>) | undefined,
  ): Promise<void> {
    const { presence, events, devices } = this.deps;
    const steps: [string, () => Promise<unknown>][] = [
      ['unsubscribe', async () => unsubscribe?.()],
      ['remove presence', () => presence.remove(stream.id)],
      ...stream.listen.map((t): [string, () => Promise<unknown>] => [
        'publish',
        () => events.publish(t),
      ]),
    ];
    if (stream.registered !== undefined && devices !== null) {
      const id = stream.registered.id;
      steps.push([
        'touch last seen',
        () => devices.touchLastSeen(id, new Date()),
      ]);
    }
    for (const [what, run] of steps) {
      try {
        await run();
      } catch (err) {
        log.error(`stream cleanup: ${what} failed`, { error: errorName(err) });
      }
    }
  }
}

function event(value: MessageInitShape<typeof EventSchema>['event']): Event {
  return create(EventSchema, { event: value });
}

/** Each clipboard, followed by the items the tab sees now that it's in it. */
async function* withItems(
  clipboards: readonly Clipboard[],
  items: ItemFeed,
): AsyncGenerator<Event> {
  for (const clipboard of clipboards) {
    yield event({ case: 'clipboard', value: clipboard });
    for (const item of await items.after(clipboard)) {
      yield event({ case: 'item', value: item });
    }
  }
}

/**
 * Wakes the loop at a time, on a bus event, or when the client goes away,
 * whichever comes first. An event while the loop is busy isn't lost: the next
 * wait returns at once.
 */
class Wakeup {
  private notified = false;
  private wakeNow: (() => void) | undefined;

  constructor(private readonly signal: AbortSignal) {
    signal.addEventListener('abort', this.notify);
  }

  readonly notify = (): void => {
    this.notified = true;
    this.wakeNow?.();
  };

  async until(at: number): Promise<void> {
    if (!this.notified) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, Math.max(0, at - Date.now()));
        function done() {
          clearTimeout(timer);
          resolve();
        }
        this.wakeNow = done;
      });
      this.wakeNow = undefined;
    }
    this.notified = false;
  }

  dispose(): void {
    this.signal.removeEventListener('abort', this.notify);
  }
}
