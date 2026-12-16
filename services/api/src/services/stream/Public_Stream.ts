import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import {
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
import { topics } from '../../stores/events';
import type { ServiceDeps } from '..';
import { registeredDevice } from '../device/check';
import { checkedInfo } from '../device/validate';
import { limitsFor } from './limits';
import { buildMyDevices, buildNearby } from './snapshot';
import { isStreamId, newStreamId } from './streamId';

/*
 * The one live stream per tab (docs/devices.md, "Presence"). While it's open
 * the device is online: one PresenceRecord per stream, refreshed every third
 * of PRESENCE_TTL. It sends Connected, Limits, then presence events.
 */

/** What one open stream knows about itself. */
interface OpenStream {
  readonly id: string;
  readonly caller: PublicCaller;
  readonly ipGroup: string;
  /** The caller's device, when it's registered to the caller's account. */
  readonly registered: DeviceRecord | undefined;
  readonly topics: readonly string[];
}

export class Public_Stream
  extends PublicHandler
  implements ServiceImpl<typeof PublicStreamService>
{
  constructor(private readonly deps: ServiceDeps) {
    super();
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
    let unsubscribe: (() => Promise<void>) | undefined;
    try {
      // Listen before telling anyone and before the first snapshot, so no
      // change in between is missed.
      unsubscribe = await this.deps.events.subscribe(stream.topics, () => {});
      await Promise.all(stream.topics.map((t) => this.deps.events.publish(t)));

      yield event({ case: 'connected', value: { streamId: stream.id } });
      yield event({
        case: 'limits',
        value: limitsFor(this.deps.config, caller),
      });
      const myDevices = await this.readMyDevices(stream);
      yield event({
        case: 'presence',
        value: await this.snapshot(stream, myDevices),
      });

      await new Promise<void>((resolve) => {
        if (ctx.signal.aborted) resolve();
        ctx.signal.addEventListener('abort', () => resolve(), { once: true });
      });
    } finally {
      await this.close(stream, unsubscribe);
      finished();
    }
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
    const groups = new Set([caller.ipGroup]);
    if (previousStreamId !== undefined && isStreamId(previousStreamId)) {
      const previous = await presence.get(previousStreamId);
      if (previous?.deviceId === caller.device.id) {
        await presence.remove(previousStreamId);
        groups.add(previous.publicIp);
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
        createdAt: timestampFromMs(now),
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
    return {
      id,
      caller,
      ipGroup: caller.ipGroup,
      registered,
      topics: [
        ...[...groups].map(topics.ip),
        ...(caller.user === undefined ? [] : [topics.user(caller.user.id)]),
      ],
    };
  }

  /** The account's registered devices, from the database. */
  private async readMyDevices(stream: OpenStream): Promise<DeviceRecord[]> {
    const user = stream.caller.user;
    if (user === undefined || this.deps.devices === null) return [];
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
      ...[topics.ip(stream.ipGroup), ...stream.topics.filter(isUserTopic)].map(
        (t): [string, () => Promise<unknown>] => [
          'publish',
          () => events.publish(t),
        ],
      ),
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

const isUserTopic = (topic: string) => topic.startsWith(topics.user(''));
