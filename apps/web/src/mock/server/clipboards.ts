import { create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError, type ServiceImpl } from '@connectrpc/connect';
import { SIGNATURE_MAX_SIZE } from '@clipboard/config';
import {
  AccessError_Reason,
  AccessErrorSchema,
  Clipboard_CloseReason,
  Clipboard_KeyAlgorithm,
  Clipboard_State,
  ClipboardRecordSchema,
  Member_Status,
  type PublicClipboardService,
} from '@clipboard/proto-gen';
import { generateCode, nextIdleExpiryMs } from '@clipboard/protocol';
import { callerOf } from './callers';
import { ownerGone } from './itemLife';
import {
  assertOpen,
  callerStream,
  closeEntry,
  entryOf,
  ownedByCaller,
  publishClipboard,
  scheduleClose,
  touchClipboard,
} from './lifecycle';
import { assertUnderClipboardLimit, TIER_ENUM } from './limits';
import { memberLeaves, moveMember } from './members';
import {
  type ClipboardEntry,
  newId,
  now,
  nowMs,
  type ServerState,
} from './state';
import { closeStream } from './stream';
import { closedStub, ownerView, viewFor } from './views';

/*
 * PublicClipboardService: starting, extending, new codes, closing and leaving
 * (docs/clipboards.md). Joining's handlers are in joining.ts.
 */

const KEY_BYTES = 32;

function newCode(state: ServerState): string {
  for (;;) {
    const code = generateCode();
    if (!state.codes.has(code) && !state.retiredCodes.has(code)) {
      return code;
    }
  }
}

/** The owner tab leaves: alone it closes, with members its owner is gone. */
function ownerLeaves(state: ServerState, entry: ClipboardEntry): void {
  if (!entry.members.some((m) => m.status === Member_Status.JOINED)) {
    closeEntry(state, entry, Clipboard_CloseReason.OWNER_LEFT);
    return;
  }
  const { id } = entry.record;
  entry.record.ownerLeftAt = now(state);
  ownerGone(state, entry);
  state.streams.get(entry.record.ownerStreamId)?.clipboardIds.delete(id);
  // Nobody can approve or wrap keys any more: waiting entries end, and no
  // longer count toward their tab's clipboard limit.
  for (const m of entry.members) {
    if (
      m.status === Member_Status.INVITED ||
      m.status === Member_Status.PENDING
    ) {
      moveMember(state, entry, m, Member_Status.CANCELLED);
    }
  }
  publishClipboard(state, entry);
}

export function clipboardService(
  state: ServerState,
): Partial<ServiceImpl<typeof PublicClipboardService>> {
  return {
    async createClipboard(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const stream = callerStream(state, caller, req.streamId);
      if (caller.user === null && state.opts.createDisabled) {
        throw new ConnectError(
          'Anonymous sharing is temporarily unavailable.',
          Code.PermissionDenied,
          undefined,
          [
            {
              desc: AccessErrorSchema,
              value: { reason: AccessError_Reason.LOGIN_REQUIRED },
            },
          ],
        );
      }
      if (
        req.ownerKeyAlgorithm !== Clipboard_KeyAlgorithm.X25519 ||
        req.ownerPublicKey.length !== KEY_BYTES ||
        (req.ownerKeySignature?.length ?? 0) > SIGNATURE_MAX_SIZE
      ) {
        throw new ConnectError('Malformed owner key.', Code.InvalidArgument);
      }
      assertUnderClipboardLimit(state, caller, stream);
      const createdMs = nowMs(state);
      const maxMs = createdMs + state.opts.lifetimeMs;
      const record = create(ClipboardRecordSchema, {
        id: newId(),
        code: newCode(state),
        owner: { deviceId: caller.deviceId, info: stream.info },
        ownerPublicKey: req.ownerPublicKey,
        ownerKeyAlgorithm: req.ownerKeyAlgorithm,
        state: Clipboard_State.OPEN,
        onAccount: caller.user !== null,
        maxDevices: state.opts.limits[caller.tier].clipboardMaxDevices,
        idleExpiresAt: timestampFromMs(
          nextIdleExpiryMs(createdMs, state.opts.idleTtlMs, maxMs),
        ),
        maxExpiresAt: timestampFromMs(maxMs),
        createdAt: timestampFromMs(createdMs),
        ownerStreamId: stream.id,
        ownerUserId: caller.user?.id,
        ownerTier: TIER_ENUM[caller.tier],
        updatedAt: timestampFromMs(createdMs),
        ownerKeySignature: req.ownerKeySignature,
      });
      const entry: ClipboardEntry = {
        record,
        members: [],
        closeTimer: undefined,
      };
      state.clipboards.set(record.id, entry);
      state.codes.set(record.code, record.id);
      stream.clipboardIds.add(record.id);
      scheduleClose(state, entry);
      publishClipboard(state, entry);
      return ownerView(state, entry);
    },

    async extendClipboard(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const entry = ownedByCaller(state, caller, req.id, req.streamId);
      touchClipboard(state, entry);
      publishClipboard(state, entry);
      return ownerView(state, entry);
    },

    async createClipboardCode(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const entry = ownedByCaller(state, caller, req.id, req.streamId);
      const r = entry.record;
      state.codes.delete(r.code);
      // The old code stops working at once: "This clipboard has closed".
      state.retiredCodes.add(r.code);
      r.code = newCode(state);
      r.updatedAt = now(state);
      state.codes.set(r.code, r.id);
      publishClipboard(state, entry);
      return ownerView(state, entry);
    },

    async closeClipboard(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const entry = entryOf(state, req.id);
      const stream = callerStream(state, caller, req.streamId);
      const r = entry.record;
      let reason: Clipboard_CloseReason;
      if (r.ownerStreamId === stream.id) {
        reason = Clipboard_CloseReason.BY_OWNER;
      } else if (r.onAccount && r.ownerUserId === caller.user?.id) {
        reason = Clipboard_CloseReason.FROM_ACCOUNT;
      } else {
        throw new ConnectError('Not the owner.', Code.PermissionDenied);
      }
      assertOpen(entry);
      closeEntry(state, entry, reason);
      // Never someone else's view: a tab that doesn't see it gets the stub.
      return viewFor(state, entry, stream) ?? closedStub(r.id);
    },

    async leaveClipboards(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const max = state.opts.limits[caller.tier].maxClipboards;
      if (max !== undefined && req.clipboardIds.length > max) {
        throw new ConnectError('Too many clipboard IDs.', Code.InvalidArgument);
      }
      // The stream may be gone already: an inactive tab can leave too.
      for (const id of req.clipboardIds) {
        const entry = state.clipboards.get(id);
        if (entry === undefined) {
          continue;
        }
        const r = entry.record;
        if (r.state !== Clipboard_State.OPEN) {
          continue;
        }
        if (
          r.ownerStreamId === req.streamId &&
          r.owner?.deviceId === caller.deviceId &&
          r.ownerLeftAt === undefined
        ) {
          ownerLeaves(state, entry);
        } else {
          memberLeaves(state, entry, req.streamId, caller.deviceId);
        }
      }
      const stream = state.streams.get(req.streamId);
      if (req.tabClosing && stream?.deviceId === caller.deviceId) {
        closeStream(state, stream);
      }
      return {};
    },
  };
}
