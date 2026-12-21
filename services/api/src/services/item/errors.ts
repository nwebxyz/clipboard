import { ItemError_Reason } from '@clipboard/proto-gen';
import { Code, ConnectError } from '@connectrpc/connect';
import { itemError } from '../../errors';

/*
 * The item domain's errors, each with its fixed message (docs/items.md,
 * "Errors the client acts on"). The client switches on the code and the
 * ItemError reason, never on the text.
 */

/** Unknown, or already cancelled, failed or deleted. */
export const unknownItem = (): ConnectError =>
  new ConnectError('Unknown item.', Code.NotFound);

const denied = (message: string): ConnectError =>
  new ConnectError(message, Code.PermissionDenied);

export const notInClipboard = (): ConnectError =>
  denied('Not the owner tab or a joined member.');

export const notUploader = (): ConnectError =>
  denied('Only the uploader can do this.');

export const notDeleter = (): ConnectError =>
  denied('Only the uploader or the owner can delete this.');

export const notOwnersItem = (): ConnectError =>
  denied("Not one of the owner's items.");

export const noKey = (): ConnectError => denied('No key for this item.');

const outOfTurn = (message: string): ConnectError =>
  new ConnectError(message, Code.FailedPrecondition);

export const notUploading = (): ConnectError =>
  outOfTurn('This item is not uploading.');

export const stillUploading = (): ConnectError =>
  outOfTurn('This item is still uploading.');

/** Storage has more than was declared, or lost the upload: the item fails. */
export const uploadFailed = (): ConnectError =>
  outOfTurn("What was uploaded doesn't match this item.");

export const tooLarge = (): ConnectError =>
  itemError(
    Code.ResourceExhausted,
    ItemError_Reason.TOO_LARGE,
    'This item is over your size limit.',
  );

export const itemLimit = (): ConnectError =>
  itemError(
    Code.ResourceExhausted,
    ItemError_Reason.ITEM_LIMIT,
    "You've added as many items as this clipboard allows.",
  );

export const ownerGone = (): ConnectError =>
  itemError(
    Code.FailedPrecondition,
    ItemError_Reason.OWNER_GONE,
    'The owner has left.',
  );

export const uploadIncomplete = (
  missingParts: readonly number[],
): ConnectError =>
  itemError(
    Code.FailedPrecondition,
    ItemError_Reason.UPLOAD_INCOMPLETE,
    'A part is missing.',
    missingParts,
  );
