import { Code, ConnectError } from '@connectrpc/connect';
import {
  ClipboardError_Reason,
  ClipboardErrorSchema,
  Member_Status,
} from '@clipboard/proto-gen';
import type { JoinView } from '../types.js';

/*
 * How joining reads the API's answers (docs/joining.md, "Errors the client
 * acts on"), and the errors the owner tab gives. Messages are fixed text:
 * nothing secret ever goes in an error.
 */

/** The JoinView error a refusal shows on the card, or undefined for the caller's. */
export function joinErrorOf(err: unknown): JoinView['error'] {
  const e = ConnectError.from(err);
  switch (e.findDetails(ClipboardErrorSchema)[0]?.reason) {
    case ClipboardError_Reason.CLOSED:
      return 'closed';
    case ClipboardError_Reason.FULL:
      return 'full';
    case ClipboardError_Reason.CLIPBOARD_LIMIT:
      return 'clipboard-limit';
    case ClipboardError_Reason.OWNER_INACTIVE:
      return 'owner-inactive';
    case ClipboardError_Reason.JOINED_ON_ANOTHER_TAB:
      return 'other-tab';
    case ClipboardError_Reason.TOO_MANY_REQUESTS:
      return 'too-many-requests';
    case undefined:
      return e.code === Code.NotFound ? 'not-found' : undefined;
    default:
      return undefined;
  }
}

/** The JoinView error of an entry that ended without joining. */
export const ENDINGS: Partial<Record<Member_Status, JoinView['error']>> = {
  [Member_Status.REJECTED]: 'rejected',
  [Member_Status.DECLINED]: 'declined',
  [Member_Status.CANCELLED]: 'cancelled',
};

/**
 * Whether a refused AnswerJoin or RevealJoin would be refused again: a key
 * that doesn't match its commitment, or not this tab's to send. Anything else
 * (a drop, a step out of turn) is sent again on the next snapshot.
 */
export function isFinal(err: unknown): boolean {
  const { code } = ConnectError.from(err);
  return code === Code.InvalidArgument || code === Code.PermissionDenied;
}

export type JoinErrorReason = 'owner-not-listed';

const JOIN_MESSAGES: Record<JoinErrorReason, string> = {
  'owner-not-listed':
    "The owner device isn't in My devices yet. Try again in a moment.",
};

/** Why a code join of the user's own clipboard didn't start: nothing is sent. */
export class JoinError extends Error {
  constructor(readonly reason: JoinErrorReason) {
    super(JOIN_MESSAGES[reason]);
    this.name = 'JoinError';
  }
}

export type ApproveErrorReason =
  | 'not-owner'
  | 'not-answered'
  | 'not-waiting'
  | 'not-revealed'
  | 'key-mismatch'
  | 'rejected'
  | 'own-device'
  | 'not-new-device'
  | 'device-changed';

const APPROVE_MESSAGES: Record<ApproveErrorReason, string> = {
  'not-owner': 'Only the owner tab can do this.',
  'not-answered': "This tab didn't answer this request.",
  'not-waiting': "This device isn't waiting for approval.",
  'not-revealed': "The device hasn't sent its key yet.",
  'key-mismatch': "The device's key doesn't match the one it committed to.",
  rejected: 'This request was rejected.',
  'own-device': 'This is one of your devices: use Trust & accept.',
  'not-new-device': "This isn't a new device of your account.",
  'device-changed': 'This request now names another device.',
};

/** Why the owner tab won't approve: no AcceptJoin goes out. */
export class ApproveError extends Error {
  constructor(readonly reason: ApproveErrorReason) {
    super(APPROVE_MESSAGES[reason]);
    this.name = 'ApproveError';
  }
}
