import { create } from '@bufbuild/protobuf';
import { Code, ConnectError, type ServiceImpl } from '@connectrpc/connect';
import { SIGNATURE_MAX_SIZE } from '@clipboard/config';
import { bytesEqual, commitmentMatches } from '@clipboard/crypto';
import {
  type Clipboard,
  Clipboard_KeyAlgorithm,
  Member_Status,
  Member_Via,
  MemberRecordSchema,
  type PublicClipboardService,
} from '@clipboard/proto-gen';
import { normalizeCode } from '@clipboard/protocol';
import { callerOf } from './callers';
import {
  assertOpen,
  callerStream,
  closedError,
  entryOf,
  ownedByCaller,
  publishClipboard,
  touchClipboard,
} from './lifecycle';
import { openInviteOf } from './invites';
import { assertUnderClipboardLimit } from './limits';
import {
  addMember,
  assertPendingSlot,
  assertRoomToJoin,
  checkRequester,
  endDeadEntries,
  memberIn,
  moveMember,
} from './members';
import {
  type ClipboardEntry,
  newId,
  now,
  type OpenStream,
  type ServerState,
} from './state';
import { closedStub, lookupView, ownerView, viewFor } from './views';

/*
 * Joining (docs/joining.md): LookupClipboard for a code, then the three steps
 * (RequestJoin commits, AnswerJoin answers, RevealJoin reveals), then
 * AcceptJoin or DeclineJoin, and RemoveMember. Each step is refused out of
 * turn, and AnswerJoin and RevealJoin set their field once. An invite
 * (invites.ts) comes in through RequestJoin too, and so does one of the
 * account's own devices (ACCOUNT), with no code. The API never decides trust:
 * it passes the signatures on.
 */

const KEY_BYTES = 32;
const COMMITMENT_BYTES = 32;
const NONCE_BYTES = 32;

function invalid(message: string): ConnectError {
  return new ConnectError(message, Code.InvalidArgument);
}

function outOfTurn(message: string): ConnectError {
  return new ConnectError(message, Code.FailedPrecondition);
}

/** The calling tab's view after the call; never someone else's. */
function callerView(
  state: ServerState,
  entry: ClipboardEntry,
  stream: OpenStream,
): Clipboard {
  return viewFor(state, entry, stream) ?? closedStub(entry.record.id);
}

export function joiningService(
  state: ServerState,
): Partial<ServiceImpl<typeof PublicClipboardService>> {
  return {
    async lookupClipboard(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      callerStream(state, caller, req.streamId);
      // As typed: case and the dash don't matter.
      const code = normalizeCode(req.code);
      let id = code === null ? undefined : state.codes.get(code);
      if (id === undefined && code !== null && !state.retiredCodes.has(code)) {
        // The mock's script may make one for it (debug.onUnknownCode).
        await state.unknownCode?.(code).catch(() => undefined);
        id = state.codes.get(code);
      }
      if (id === undefined) {
        if (code !== null && state.retiredCodes.has(code)) {
          throw closedError();
        }
        throw new ConnectError('No clipboard with this code.', Code.NotFound);
      }
      const entry = entryOf(state, id);
      assertOpen(entry);
      return lookupView(state, entry, caller.deviceId);
    },

    async requestJoin(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const stream = callerStream(state, caller, req.streamId);
      if (
        req.keyCommitment.length !== COMMITMENT_BYTES ||
        req.keyAlgorithm !== Clipboard_KeyAlgorithm.X25519
      ) {
        throw invalid('Malformed key commitment.');
      }
      const entry = entryOf(state, req.clipboardId);
      const r = entry.record;
      // Every check first, in the order docs/joining.md gives; then changes.
      const { repeat, dead } = checkRequester(
        state,
        entry,
        stream,
        req.keyCommitment,
      );
      if (repeat !== undefined) {
        return callerView(state, entry, stream);
      }
      // An open invite for the device makes it INVITE, a clipboard on the
      // caller's own account ACCOUNT, else it's a code join, which must carry
      // the current code: New code stops the old one.
      const invite = openInviteOf(entry.members, caller.deviceId);
      const account =
        !invite &&
        r.onAccount &&
        caller.user !== null &&
        r.ownerUserId === caller.user.id;
      if (!invite && !account && normalizeCode(req.code ?? '') !== r.code) {
        throw closedError();
      }
      assertRoomToJoin(state, entry, dead);
      // An invite was counted toward the waiting places when it was made, and
      // counts toward this tab's clipboard limit only when it accepts.
      if (!invite) {
        assertPendingSlot(entry, dead);
        assertUnderClipboardLimit(state, caller, stream, r.id);
      }

      endDeadEntries(state, entry, dead);
      if (invite) {
        moveMember(state, entry, invite, Member_Status.PENDING);
        // This tab holds it now; the IP is the one that sent the commitment.
        Object.assign(invite, {
          streamId: stream.id,
          info: stream.info,
          keyAlgorithm: req.keyAlgorithm,
          keyCommitment: new Uint8Array(req.keyCommitment),
          publicIp: caller.ip,
          userId: caller.user?.id,
        });
        publishClipboard(state, entry);
        return callerView(state, entry, stream);
      }
      const at = now(state);
      addMember(
        entry,
        create(MemberRecordSchema, {
          id: newId(),
          deviceId: caller.deviceId,
          info: stream.info,
          keyAlgorithm: req.keyAlgorithm,
          via: account ? Member_Via.ACCOUNT : Member_Via.CODE,
          status: Member_Status.PENDING,
          publicIp: caller.ip,
          createdAt: at,
          clipboardId: r.id,
          streamId: stream.id,
          userId: caller.user?.id,
          updatedAt: at,
          keyCommitment: new Uint8Array(req.keyCommitment),
        }),
      );
      stream.clipboardIds.add(r.id);
      // Not activity: a request alone doesn't move the idle close.
      publishClipboard(state, entry);
      return callerView(state, entry, stream);
    },

    async answerJoin(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const entry = ownedByCaller(state, caller, req.clipboardId, req.streamId);
      const m = memberIn(entry, req.memberId);
      if (req.ownerNonce.length !== NONCE_BYTES) {
        throw invalid('Malformed owner nonce.');
      }
      if (m.status !== Member_Status.PENDING || m.keyCommitment.length === 0) {
        throw outOfTurn('Nothing to answer.');
      }
      if (m.ownerNonce.length > 0) {
        // Set once: the same value again is a lost response.
        if (bytesEqual(m.ownerNonce, req.ownerNonce)) {
          return ownerView(state, entry);
        }
        throw outOfTurn('Answered already.');
      }
      m.ownerNonce = new Uint8Array(req.ownerNonce);
      m.updatedAt = now(state);
      publishClipboard(state, entry);
      return ownerView(state, entry);
    },

    async revealJoin(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const stream = callerStream(state, caller, req.streamId);
      const entry = entryOf(state, req.clipboardId);
      assertOpen(entry);
      const m = memberIn(entry, req.memberId);
      if (m.streamId !== stream.id) {
        throw new ConnectError('Not the tab asking.', Code.PermissionDenied);
      }
      if (
        req.publicKey.length !== KEY_BYTES ||
        (req.keySignature?.length ?? 0) > SIGNATURE_MAX_SIZE
      ) {
        throw invalid('Malformed public key.');
      }
      if (m.status !== Member_Status.PENDING || m.ownerNonce.length === 0) {
        throw outOfTurn('Not answered yet.');
      }
      const id = entry.record.id;
      if (!(await commitmentMatches(m.keyCommitment, id, req.publicKey))) {
        throw invalid('The key does not match its commitment.');
      }
      // A repeat with the same key changes nothing.
      if (m.publicKey.length === 0) {
        m.publicKey = new Uint8Array(req.publicKey);
        m.keySignature = req.keySignature;
        m.updatedAt = now(state);
        publishClipboard(state, entry);
      }
      return callerView(state, entry, stream);
    },

    async acceptJoin(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const stream = callerStream(state, caller, req.streamId);
      const entry = entryOf(state, req.clipboardId);
      assertOpen(entry);
      const m = memberIn(entry, req.memberId);
      // The approving side: the tab holding an invite, the owner tab for the
      // rest.
      const invite = m.via === Member_Via.INVITE;
      const approving = invite
        ? m.streamId === stream.id && m.deviceId === caller.deviceId
        : entry.record.ownerStreamId === stream.id;
      if (!approving) {
        throw new ConnectError(
          'Not the approving side.',
          Code.PermissionDenied,
        );
      }
      if (m.status !== Member_Status.PENDING || m.publicKey.length === 0) {
        throw outOfTurn('Not revealed yet.');
      }
      assertRoomToJoin(state, entry);
      // An invite counts toward the invited tab's clipboard limit from now.
      const id = entry.record.id;
      if (invite) {
        assertUnderClipboardLimit(state, caller, stream, id);
      }
      moveMember(state, entry, m, Member_Status.JOINED);
      if (invite) {
        stream.clipboardIds.add(id);
      }
      // A device joining is activity.
      touchClipboard(state, entry);
      publishClipboard(state, entry);
      return callerView(state, entry, stream);
    },

    async declineJoin(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const stream = callerStream(state, caller, req.streamId);
      const entry = entryOf(state, req.clipboardId);
      assertOpen(entry);
      const m = memberIn(entry, req.memberId);
      const byOwner = entry.record.ownerStreamId === stream.id;
      const bySide =
        m.deviceId === caller.deviceId &&
        (m.streamId === stream.id || m.status === Member_Status.INVITED);
      if (!byOwner && !bySide) {
        throw new ConnectError(
          'Not a side of this entry.',
          Code.PermissionDenied,
        );
      }
      if (
        m.status !== Member_Status.INVITED &&
        m.status !== Member_Status.PENDING
      ) {
        throw outOfTurn('It has ended or joined.');
      }
      const invite = m.via === Member_Via.INVITE;
      const to = byOwner
        ? invite
          ? Member_Status.CANCELLED
          : Member_Status.REJECTED
        : invite
          ? Member_Status.DECLINED
          : Member_Status.CANCELLED;
      moveMember(state, entry, m, to);
      publishClipboard(state, entry);
      return callerView(state, entry, stream);
    },

    async removeMember(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const entry = ownedByCaller(state, caller, req.clipboardId, req.streamId);
      const m = memberIn(entry, req.memberId);
      moveMember(state, entry, m, Member_Status.REMOVED);
      publishClipboard(state, entry);
      return ownerView(state, entry);
    },
  };
}
