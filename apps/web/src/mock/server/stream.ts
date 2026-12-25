import { create } from '@bufbuild/protobuf';
import { Code, ConnectError, type ServiceImpl } from '@connectrpc/connect';
import {
  type Clipboard,
  Clipboard_State,
  type Event,
  EventSchema,
  type PublicStreamService,
  StreamError_Reason,
  StreamErrorSchema,
} from '@clipboard/proto-gen';
import { type Caller, callerOf } from './callers';
import { deviceOffline, deviceOnline } from './invites';
import { expireUploads, itemEventsFor, moveUploads } from './itemLife';
import { callerStream, clipboardEvent, publishClipboard } from './lifecycle';
import { limitsFor } from './limits';
import { checkedInfo } from './names';
import { deviceSeen, presenceFor, publishPresence } from './presence';
import {
  type ClipboardEntry,
  newId,
  type OpenStream,
  type ServerState,
} from './state';
import { closedStub, countsTowardLimit, viewFor } from './views';

/*
 * PublicStreamService.Subscribe: one stream per tab, carrying presence and
 * every clipboard the tab sees (docs/clipboards.md, "One stream per tab"),
 * with its heartbeat and the takeover on a reconnect.
 */

/** One stream's events, in order, with its heartbeat. */
export interface StreamQueue {
  push(e: Event): void;
  /** Ends the stream: its iteration throws `err`, or just ends without one. */
  close(err?: unknown): void;
  /** Wakes the iteration to look again (events were held). */
  notify(): void;
  events(signal: AbortSignal): AsyncGenerator<Event, void>;
}

const heartbeat = (): Event =>
  create(EventSchema, { event: { case: 'heartbeat', value: {} } });

function createStreamQueue(state: ServerState): StreamQueue {
  const { clock, presenceTtlMs } = state.opts;
  // A heartbeat after a third of PRESENCE_TTL with nothing else sent.
  const heartbeatMs = presenceTtlMs / 3;
  const buffer: Event[] = [];
  let closed = false;
  let closeError: unknown;
  let wakeup: (() => void) | undefined;
  let beat: number | undefined;

  function arm() {
    if (beat !== undefined) {
      clock.clearTimeout(beat);
    }
    beat = clock.setTimeout(() => {
      beat = undefined;
      if (closed) {
        return;
      }
      if (state.heartbeatsPaused) {
        arm();
      } else {
        push(heartbeat());
      }
    }, heartbeatMs);
  }

  function notify() {
    const w = wakeup;
    wakeup = undefined;
    w?.();
  }

  function push(e: Event) {
    if (closed) {
      return;
    }
    buffer.push(e);
    arm();
    notify();
  }

  arm();
  return {
    push,
    notify,
    close(err) {
      if (closed) {
        return;
      }
      closed = true;
      closeError = err;
      // A drop loses whatever was still on its way.
      buffer.length = 0;
      if (beat !== undefined) {
        clock.clearTimeout(beat);
      }
      notify();
    },
    async *events(signal) {
      signal.addEventListener('abort', notify);
      try {
        for (;;) {
          if (closed) {
            if (closeError !== undefined) {
              throw closeError;
            }
            return;
          }
          if (signal.aborted) {
            return;
          }
          const next = state.eventsHeld ? undefined : buffer.shift();
          if (next !== undefined) {
            yield next;
            continue;
          }
          await new Promise<void>((resolve) => (wakeup = resolve));
        }
      } finally {
        signal.removeEventListener('abort', notify);
      }
    },
  };
}

/**
 * Ends a stream, if it's still open: its clipboards and, unless `announce` is
 * false, its device's presence update.
 */
export function closeStream(
  state: ServerState,
  stream: OpenStream,
  err?: unknown,
  announce = true,
): void {
  if (state.streams.get(stream.id) !== stream) {
    return;
  }
  state.streams.delete(stream.id);
  stream.queue.close(err);
  // Its uploads fail unless a reconnect takes them over in time.
  expireUploads(state, stream.id);
  // Its clipboards' owner or member now looks inactive.
  for (const entry of state.clipboards.values()) {
    if (entry.record.state !== Clipboard_State.OPEN) {
      continue;
    }
    const holds =
      entry.record.ownerStreamId === stream.id ||
      entry.members.some((m) => m.streamId === stream.id);
    if (holds) {
      publishClipboard(state, entry);
    }
  }
  const online = [...state.streams.values()].some(
    (s) => s.deviceId === stream.deviceId,
  );
  if (!online) {
    deviceSeen(state, stream.deviceId);
  }
  if (announce) {
    publishPresence(state, stream);
  }
  if (!online) {
    deviceOffline(state, stream.deviceId);
  }
}

/**
 * On a reconnect, moves to `stream` what `previousStreamId` owned or held
 * among `ids`, when that was one of the caller's device's streams
 * (docs/clipboards.md, "Reconnecting"). Returns the clipboards it moved.
 */
function takeOver(
  state: ServerState,
  caller: Caller,
  stream: OpenStream,
  previousStreamId: string,
  ids: readonly string[],
): ClipboardEntry[] {
  const moved: ClipboardEntry[] = [];
  for (const id of ids) {
    const entry = state.clipboards.get(id);
    if (entry === undefined) {
      continue;
    }
    const r = entry.record;
    let changed = false;
    let counts = false;
    if (
      r.ownerStreamId === previousStreamId &&
      r.owner?.deviceId === caller.deviceId
    ) {
      r.ownerStreamId = stream.id;
      changed = true;
      counts = r.ownerLeftAt === undefined;
    }
    for (const m of entry.members) {
      if (m.streamId !== previousStreamId || m.deviceId !== caller.deviceId) {
        continue;
      }
      m.streamId = stream.id;
      changed = true;
      counts ||= countsTowardLimit(m);
    }
    if (!changed) {
      continue;
    }
    if (counts && r.state === Clipboard_State.OPEN) {
      stream.clipboardIds.add(id);
    }
    moved.push(entry);
  }
  moveUploads(
    state,
    previousStreamId,
    stream.id,
    new Set(moved.map((e) => e.record.id)),
  );
  return moved;
}

/** Connected, Limits, Presence, then each clipboard the new stream sees. */
function firstEvents(
  state: ServerState,
  caller: Caller,
  stream: OpenStream,
  listed: readonly string[],
): void {
  const { queue } = stream;
  queue.push(
    create(EventSchema, {
      event: { case: 'connected', value: { streamId: stream.id } },
    }),
  );
  queue.push(
    create(EventSchema, {
      event: { case: 'limits', value: limitsFor(state.opts, caller.tier) },
    }),
  );
  queue.push(presenceFor(state, stream));
  const send = (c: Clipboard) => queue.push(clipboardEvent(c));
  for (const entry of state.clipboards.values()) {
    // A closed one only when the tab asked about it.
    const open = entry.record.state === Clipboard_State.OPEN;
    if (!open && !listed.includes(entry.record.id)) {
      continue;
    }
    const view = viewFor(state, entry, stream);
    if (view === undefined) {
      continue;
    }
    send(view);
    // Each clipboard is followed by its items.
    for (const e of itemEventsFor(state, entry, stream)) {
      queue.push(e);
    }
  }
  for (const id of listed) {
    if (!state.clipboards.has(id)) {
      send(closedStub(id));
    }
  }
}

export function streamService(
  state: ServerState,
): Partial<ServiceImpl<typeof PublicStreamService>> {
  return {
    async *subscribe(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const info = checkedInfo(req.info);
      if (state.fullIps.has(caller.ip)) {
        throw new ConnectError(
          'Too many streams on this network.',
          Code.ResourceExhausted,
          undefined,
          [
            {
              desc: StreamErrorSchema,
              value: { reason: StreamError_Reason.STREAM_LIMIT },
            },
          ],
        );
      }
      const max = state.opts.limits[caller.tier].maxClipboards;
      if (max !== undefined && req.clipboardIds.length > max) {
        throw new ConnectError('Too many clipboard IDs.', Code.InvalidArgument);
      }
      const stream: OpenStream = {
        id: newId(),
        deviceId: caller.deviceId,
        info,
        ip: caller.ip,
        user: caller.user,
        previousStreamId: req.previousStreamId,
        clipboardIds: new Set(),
        queue: createStreamQueue(state),
      };
      let moved: ClipboardEntry[] = [];
      if (req.previousStreamId !== undefined) {
        moved = takeOver(
          state,
          caller,
          stream,
          req.previousStreamId,
          req.clipboardIds,
        );
        // Only the same tab knows its stream ID: the old one goes now. The
        // device stays online, so its presence is announced once, below.
        const old = state.streams.get(req.previousStreamId);
        if (old !== undefined && old.deviceId === caller.deviceId) {
          closeStream(state, old, undefined, false);
        }
      }
      // Registered only now, so nothing reaches it before Connected.
      state.streams.set(stream.id, stream);
      deviceOnline(state, stream.deviceId);
      deviceSeen(state, stream.deviceId, info);
      firstEvents(state, caller, stream, req.clipboardIds);
      // Others see the owner or member active again, and the device online.
      for (const entry of moved) {
        publishClipboard(state, entry, stream.id);
      }
      publishPresence(state, stream);
      // The router parks a handler at `yield` until the client reads again,
      // so a client that goes away may never let it reach `finally`: its
      // call's signal is what tells the server.
      const onAbort = () => closeStream(state, stream);
      ctx.signal.addEventListener('abort', onAbort);
      if (ctx.signal.aborted) {
        onAbort();
      }
      try {
        yield* stream.queue.events(ctx.signal);
      } finally {
        ctx.signal.removeEventListener('abort', onAbort);
        closeStream(state, stream);
      }
    },

    async answerPing(req, ctx) {
      callerStream(
        state,
        await callerOf(state, ctx.requestHeader),
        req.streamId,
      );
      return {};
    },
  };
}
