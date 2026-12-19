import { create } from '@bufbuild/protobuf';
import { timestampFromMs, timestampMs } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError } from '@connectrpc/connect';
import {
  type Clipboard,
  Clipboard_CloseReason,
  Clipboard_State,
  ClipboardError_Reason,
  ClipboardErrorSchema,
  type Event,
  EventSchema,
} from '@clipboard/proto-gen';
import { nextIdleExpiryMs } from '@clipboard/protocol';
import type { Caller } from './callers';
import { dropItems } from './itemLife';
import {
  type ClipboardEntry,
  now,
  nowMs,
  type OpenStream,
  type ServerState,
} from './state';
import { ownerView, viewFor } from './views';

/*
 * A clipboard's life, shared by every handler that touches one: finding it,
 * the typed errors, sending its new state to the streams that see it, the
 * activity that keeps it open, and closing it on time or on request.
 */

export function clipboardError(
  code: Code,
  reason: ClipboardError_Reason,
  message: string,
): ConnectError {
  return new ConnectError(message, code, undefined, [
    { desc: ClipboardErrorSchema, value: { reason } },
  ]);
}

/** The caller's open stream a request names. Unknown, or another device's: not_found. */
export function callerStream(
  state: ServerState,
  caller: Caller,
  streamId: string,
): OpenStream {
  const stream = state.streams.get(streamId);
  if (stream === undefined || stream.deviceId !== caller.deviceId) {
    throw new ConnectError('Unknown stream.', Code.NotFound);
  }
  return stream;
}

/** An open clipboard whose owner tab is the calling stream. */
export function ownedByCaller(
  state: ServerState,
  caller: Caller,
  id: string,
  streamId: string,
): ClipboardEntry {
  const entry = entryOf(state, id);
  const stream = callerStream(state, caller, streamId);
  if (entry.record.ownerStreamId !== stream.id) {
    throw new ConnectError('Not the owner tab.', Code.PermissionDenied);
  }
  assertOpen(entry);
  return entry;
}

export function entryOf(state: ServerState, id: string): ClipboardEntry {
  const entry = state.clipboards.get(id);
  if (entry === undefined) {
    throw new ConnectError('Unknown clipboard.', Code.NotFound);
  }
  return entry;
}

export function closedError(): ConnectError {
  return clipboardError(
    Code.FailedPrecondition,
    ClipboardError_Reason.CLOSED,
    'This clipboard has closed.',
  );
}

export function assertOpen(entry: ClipboardEntry): void {
  if (entry.record.state === Clipboard_State.CLOSED) {
    throw closedError();
  }
}

export function clipboardEvent(c: Clipboard): Event {
  return create(EventSchema, { event: { case: 'clipboard', value: c } });
}

/**
 * Sends the clipboard's new state to every stream that sees it, each in its
 * own view, except `exceptStreamId`, and tells the `clipboard` listeners.
 */
export function publishClipboard(
  state: ServerState,
  entry: ClipboardEntry,
  exceptStreamId?: string,
): void {
  for (const stream of state.streams.values()) {
    if (stream.id === exceptStreamId) {
      continue;
    }
    const view = viewFor(state, entry, stream);
    if (view === undefined) {
      continue;
    }
    stream.queue.push(clipboardEvent(view));
  }
  const owner = ownerView(state, entry);
  for (const fn of state.listeners.clipboard) {
    fn(owner);
  }
}

/** Closes it once, whatever the reason (docs/clipboards.md, "When a clipboard closes"). */
export function closeEntry(
  state: ServerState,
  entry: ClipboardEntry,
  reason: Clipboard_CloseReason,
): void {
  const r = entry.record;
  if (r.state === Clipboard_State.CLOSED) {
    return;
  }
  r.state = Clipboard_State.CLOSED;
  r.closeReason = reason;
  r.closedAt = now(state);
  r.updatedAt = r.closedAt;
  if (state.codes.get(r.code) === r.id) {
    state.codes.delete(r.code);
  }
  state.retiredCodes.add(r.code);
  if (entry.closeTimer !== undefined) {
    state.opts.clock.clearTimeout(entry.closeTimer);
    entry.closeTimer = undefined;
  }
  for (const stream of state.streams.values()) {
    stream.clipboardIds.delete(r.id);
  }
  // Every item and blob goes with it; the closed event covers them.
  dropItems(state, r.id);
  publishClipboard(state, entry);
}

/** Arms the timer that closes it at the sooner of its idle and maximum expiry. */
export function scheduleClose(state: ServerState, entry: ClipboardEntry): void {
  const { clock } = state.opts;
  const r = entry.record;
  if (entry.closeTimer !== undefined) {
    clock.clearTimeout(entry.closeTimer);
  }
  if (r.idleExpiresAt === undefined || r.maxExpiresAt === undefined) {
    return;
  }
  const maxMs = timestampMs(r.maxExpiresAt);
  const closeAtMs = Math.min(timestampMs(r.idleExpiresAt), maxMs);
  entry.closeTimer = clock.setTimeout(() => {
    entry.closeTimer = undefined;
    closeEntry(
      state,
      entry,
      clock.now() >= maxMs
        ? Clipboard_CloseReason.MAX_LIFETIME
        : Clipboard_CloseReason.IDLE,
    );
  }, closeAtMs - clock.now());
}

/**
 * Activity (a device joining, an item, Extend): the idle close moves to a full
 * idle TTL from now, never past the maximum lifetime. The caller publishes.
 */
export function touchClipboard(
  state: ServerState,
  entry: ClipboardEntry,
): void {
  const r = entry.record;
  if (r.maxExpiresAt === undefined) {
    return;
  }
  r.idleExpiresAt = timestampFromMs(
    nextIdleExpiryMs(
      nowMs(state),
      state.opts.idleTtlMs,
      timestampMs(r.maxExpiresAt),
    ),
  );
  r.updatedAt = now(state);
  scheduleClose(state, entry);
}
