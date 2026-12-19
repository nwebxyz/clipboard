import { ClipboardError_Reason } from '@clipboard/proto-gen';
import { Code, ConnectError } from '@connectrpc/connect';
import { clipboardError } from '../../errors';

/*
 * The clipboard domain's errors, each with its fixed message
 * (packages/proto clipboard/v1/public_service.proto, docs/clipboards.md
 * "Errors the client acts on"). The client switches on the code and the
 * ClipboardError reason, never on the text.
 */

export const unknownClipboard = (): ConnectError =>
  new ConnectError('Unknown clipboard.', Code.NotFound);

export const unknownStream = (): ConnectError =>
  new ConnectError('Unknown stream.', Code.NotFound);

export const unknownMember = (): ConnectError =>
  new ConnectError('Unknown member.', Code.NotFound);

export const unknownCode = (): ConnectError =>
  new ConnectError('No clipboard has this code.', Code.NotFound);

/** Not the tab (or device) on either side of a member entry. */
export const notASide = (): ConnectError =>
  new ConnectError('Not a side of this entry.', Code.PermissionDenied);

/** Not the owner tab, nor (where it may) its owner user. */
export const notOwner = (): ConnectError =>
  new ConnectError('Only the owner can do this.', Code.PermissionDenied);

export const closed = (): ConnectError =>
  clipboardError(
    Code.FailedPrecondition,
    ClipboardError_Reason.CLOSED,
    'This clipboard has closed.',
  );

export const clipboardLimit = (): ConnectError =>
  clipboardError(
    Code.ResourceExhausted,
    ClipboardError_Reason.CLIPBOARD_LIMIT,
    "You're already in as many clipboards as you can be.",
  );

export const full = (): ConnectError =>
  clipboardError(
    Code.ResourceExhausted,
    ClipboardError_Reason.FULL,
    'This clipboard is full.',
  );

export const ownerInactive = (): ConnectError =>
  clipboardError(
    Code.FailedPrecondition,
    ClipboardError_Reason.OWNER_INACTIVE,
    'The owner is not here now.',
  );

export const joinedOnAnotherTab = (): ConnectError =>
  clipboardError(
    Code.AlreadyExists,
    ClipboardError_Reason.JOINED_ON_ANOTHER_TAB,
    'This device is in the clipboard in another tab.',
  );

export const tooManyRequests = (): ConnectError =>
  clipboardError(
    Code.ResourceExhausted,
    ClipboardError_Reason.TOO_MANY_REQUESTS,
    'Too many requests to join. Try again later.',
  );

export const notOnNetwork = (): ConnectError =>
  clipboardError(
    Code.FailedPrecondition,
    ClipboardError_Reason.NOT_ON_NETWORK,
    'This device is no longer on your network.',
  );

/** A step out of order: bare failed_precondition. */
export const notInThisStep = (): ConnectError =>
  new ConnectError('Not in this step.', Code.FailedPrecondition);
