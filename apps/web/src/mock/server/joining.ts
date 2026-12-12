import { create } from '@bufbuild/protobuf';
import { Code, ConnectError, type ServiceImpl } from '@connectrpc/connect';
import { bytesEqual, commitmentMatches } from '@clipboard/crypto';
import {
  type Clipboard,
  Clipboard_KeyAlgorithm,
  ClipboardError_Reason,
  Member_Status,
  Member_Via,
  MemberRecordSchema,
  MemberState,
  type PublicClipboardService,
} from '@clipboard/proto-gen';
import { normalizeCode } from '@clipboard/protocol';
import { callerOf } from './callers.js';
import {
  assertOpen,
  callerStream,
  clipboardError,
  closedError,
  entryOf,
  ownedByCaller,
  publishClipboard,
  touchClipboard,
} from './lifecycle.js';
import { assertUnderClipboardLimit, CLIPBOARD_MAX_PENDING } from './limits.js';
import {
  checkRequester,
  holdsPendingSlot,
  isFull,
  memberIn,
  moveMember,
} from './members.js';
import {
  type ClipboardEntry,
  newId,
  now,
  type OpenStream,
  type ServerState,
} from './state.js';
import {
  closedStub,
  lookupView,
  ownerStateOf,
  ownerView,
  viewFor,
} from './views.js';

/*
 * Joining with the code (docs/joining.md, "Joining with the code, link or
 * QR"): LookupClipboard, then the three steps (RequestJoin commits, AnswerJoin
 * answers, RevealJoin reveals), then AcceptJoin or DeclineJoin, and
 * RemoveMember. Each step is refused out of turn, and AnswerJoin and RevealJoin
 * set their field once. Invites (Task 6) and own devices (Task 8) add their
 * ways in here.
 */

const KEY_BYTES = 32;
const COMMITMENT_BYTES = 32;
const NONCE_BYTES = 32;
const SIGNATURE_MAX_BYTES = 128;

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
      const id = code === null ? undefined : state.codes.get(code);
      if (id === undefined) {
        if (code !== null && state.retiredCodes.has(code)) throw closedError();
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
      const repeat = checkRequester(state, entry, stream, req.keyCommitment);
      if (repeat !== undefined) return callerView(state, entry, stream);
      // A code join must carry the current code: New code stops the old one.
      if (normalizeCode(req.code ?? '') !== r.code) throw closedError();
      if (ownerStateOf(state, entry) !== MemberState.ACTIVE) {
        throw clipboardError(
          Code.FailedPrecondition,
          ClipboardError_Reason.OWNER_INACTIVE,
          'The owner is not here now.',
        );
      }
      if (isFull(entry)) {
        throw clipboardError(
          Code.ResourceExhausted,
          ClipboardError_Reason.FULL,
          'This clipboard is full.',
        );
      }
      const slots = entry.members.filter(holdsPendingSlot).length;
      if (slots >= CLIPBOARD_MAX_PENDING) {
        throw clipboardError(
          Code.ResourceExhausted,
          ClipboardError_Reason.TOO_MANY_REQUESTS,
          'Too many requests to join.',
        );
      }
      assertUnderClipboardLimit(state, caller, stream);
      const at = now(state);
      entry.members.push(
        create(MemberRecordSchema, {
          id: newId(),
          deviceId: caller.deviceId,
          info: stream.info,
          keyAlgorithm: req.keyAlgorithm,
          via: Member_Via.CODE,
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
        (req.keySignature?.length ?? 0) > SIGNATURE_MAX_BYTES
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
      // The approving side of a code join is the owner tab (invites: Task 6).
      if (entry.record.ownerStreamId !== stream.id) {
        throw new ConnectError(
          'Not the approving side.',
          Code.PermissionDenied,
        );
      }
      if (m.status !== Member_Status.PENDING || m.publicKey.length === 0) {
        throw outOfTurn('Not revealed yet.');
      }
      if (ownerStateOf(state, entry) !== MemberState.ACTIVE) {
        throw clipboardError(
          Code.FailedPrecondition,
          ClipboardError_Reason.OWNER_INACTIVE,
          'The owner is not here now.',
        );
      }
      if (isFull(entry)) {
        throw clipboardError(
          Code.ResourceExhausted,
          ClipboardError_Reason.FULL,
          'This clipboard is full.',
        );
      }
      moveMember(state, entry, m, Member_Status.JOINED);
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
