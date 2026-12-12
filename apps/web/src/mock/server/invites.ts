import { create } from '@bufbuild/protobuf';
import { Code, ConnectError, type ServiceImpl } from '@connectrpc/connect';
import {
  Clipboard_State,
  ClipboardError_Reason,
  Member_Status,
  Member_Via,
  MemberRecordSchema,
  type PublicClipboardService,
} from '@clipboard/proto-gen';
import { callerOf } from './callers.js';
import {
  callerStream,
  clipboardError,
  ownedByCaller,
  publishClipboard,
} from './lifecycle.js';
import {
  addMember,
  assertPendingSlot,
  assertRoomToJoin,
  moveMember,
} from './members.js';
import { newId, now, nowMs, type ServerState } from './state.js';
import { PRESENCE_TTL_MS } from './timing.js';
import { isLive, ownerView } from './views.js';

/*
 * Inviting a device on this network (docs/joining.md): InviteDevice makes an
 * INVITED entry nobody holds yet, which every tab of the device sees. The
 * first tab that commits (RequestJoin, in joining.ts) holds it, and accepts
 * it itself (AcceptJoin). An invite counts toward CLIPBOARD_MAX_PENDING when
 * it's made, toward the invited tab's clipboard limit only when it accepts,
 * and ends when the device has had no open stream for PRESENCE_TTL.
 */

/** The device's open invite in a clipboard: INVITED, held by no tab yet. */
export function openInviteOf<
  M extends { deviceId: string; status: Member_Status; via: Member_Via },
>(members: readonly M[], deviceId: string): M | undefined {
  return members.find(
    (m) =>
      m.deviceId === deviceId &&
      m.status === Member_Status.INVITED &&
      m.via === Member_Via.INVITE,
  );
}

/** A stream of the device opened: it's online, and its invites stay. */
export function deviceOnline(state: ServerState, deviceId: string): void {
  state.offlineSince.delete(deviceId);
}

/**
 * The device's last stream closed. Unless one opens within PRESENCE_TTL, its
 * open invites end (CANCELLED), so they don't hold a waiting place forever.
 */
export function deviceOffline(state: ServerState, deviceId: string): void {
  const since = nowMs(state);
  state.offlineSince.set(deviceId, since);
  state.opts.clock.setTimeout(() => {
    // Back online since, or offline again later: that later timer decides.
    if (state.offlineSince.get(deviceId) !== since) return;
    state.offlineSince.delete(deviceId);
    for (const entry of state.clipboards.values()) {
      if (entry.record.state !== Clipboard_State.OPEN) continue;
      const invite = openInviteOf(entry.members, deviceId);
      if (invite === undefined) continue;
      moveMember(state, entry, invite, Member_Status.CANCELLED);
      publishClipboard(state, entry);
    }
  }, PRESENCE_TTL_MS);
}

export function inviteService(
  state: ServerState,
): Partial<ServiceImpl<typeof PublicClipboardService>> {
  return {
    async inviteDevice(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const entry = ownedByCaller(state, caller, req.clipboardId, req.streamId);
      const ownerStream = callerStream(state, caller, req.streamId);
      if (
        req.deviceId === '' ||
        req.deviceId === entry.record.owner?.deviceId
      ) {
        throw new ConnectError(
          'The owner device cannot be invited.',
          Code.InvalidArgument,
        );
      }
      // Online from the owner tab's public IP, as "On this network" shows it.
      const target = [...state.streams.values()].find(
        (s) => s.deviceId === req.deviceId && s.ip === ownerStream.ip,
      );
      if (target === undefined) {
        throw clipboardError(
          Code.FailedPrecondition,
          ClipboardError_Reason.NOT_ON_NETWORK,
          'This device is not on your network now.',
        );
      }
      // In it already, invited or asking: nothing changes.
      if (entry.members.some((m) => m.deviceId === req.deviceId && isLive(m))) {
        return ownerView(state, entry);
      }
      assertRoomToJoin(state, entry);
      assertPendingSlot(entry);
      const at = now(state);
      addMember(
        entry,
        create(MemberRecordSchema, {
          id: newId(),
          deviceId: req.deviceId,
          info: target.info,
          via: Member_Via.INVITE,
          status: Member_Status.INVITED,
          publicIp: target.ip,
          createdAt: at,
          clipboardId: entry.record.id,
          // No tab holds it until one commits.
          streamId: '',
          userId: target.user?.id,
          updatedAt: at,
        }),
      );
      publishClipboard(state, entry);
      return ownerView(state, entry);
    },
  };
}
