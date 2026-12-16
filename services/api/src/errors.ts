import {
  AccessError_Reason,
  AccessErrorSchema,
  type ClipboardError_Reason,
  ClipboardErrorSchema,
  type DeviceError_Reason,
  DeviceErrorSchema,
  type ItemError_Reason,
  ItemErrorSchema,
  type StreamError_Reason,
  StreamErrorSchema,
} from '@clipboard/proto-gen';
import { Code, ConnectError } from '@connectrpc/connect';

/*
 * The errors the API returns. One the client acts on carries its domain's
 * typed detail (proto rule 11); the bare ones carry none, which is how a
 * client tells "rate limited" or "log in again" apart. Messages are for
 * people and never hold a secret, a key or content.
 */

const ACCESS_MESSAGES: Readonly<Record<AccessError_Reason, string>> = {
  [AccessError_Reason.UNKNOWN]: 'Access refused.',
  [AccessError_Reason.IP_BLOCKED]: 'Access from your network is blocked.',
  [AccessError_Reason.LOGIN_REQUIRED]:
    'Log in to start a clipboard or add an item.',
};

/** `permission_denied` with an `AccessError`, and its fixed message. */
export function accessError(reason: AccessError_Reason): ConnectError {
  return new ConnectError(
    ACCESS_MESSAGES[reason],
    Code.PermissionDenied,
    undefined,
    [{ desc: AccessErrorSchema, value: { reason } }],
  );
}

export function deviceError(
  code: Code,
  reason: DeviceError_Reason,
  message: string,
): ConnectError {
  return new ConnectError(message, code, undefined, [
    { desc: DeviceErrorSchema, value: { reason } },
  ]);
}

export function streamError(
  code: Code,
  reason: StreamError_Reason,
  message: string,
): ConnectError {
  return new ConnectError(message, code, undefined, [
    { desc: StreamErrorSchema, value: { reason } },
  ]);
}

export function clipboardError(
  code: Code,
  reason: ClipboardError_Reason,
  message: string,
): ConnectError {
  return new ConnectError(message, code, undefined, [
    { desc: ClipboardErrorSchema, value: { reason } },
  ]);
}

export function itemError(
  code: Code,
  reason: ItemError_Reason,
  message: string,
  missingParts: readonly number[] = [],
): ConnectError {
  return new ConnectError(message, code, undefined, [
    {
      desc: ItemErrorSchema,
      value: { reason, missingParts: [...missingParts] },
    },
  ]);
}

/** Bare `invalid_argument`: a request the contract's bounds refuse. */
export function invalidArgument(message: string): ConnectError {
  return new ConnectError(message, Code.InvalidArgument);
}

/** Bare `resource_exhausted`: a rate limit. */
export function rateLimited(): ConnectError {
  return new ConnectError(
    'Too many requests. Try again later.',
    Code.ResourceExhausted,
  );
}

/** Bare `unauthenticated`: the login token is missing, invalid or expired. */
export function unauthenticated(): ConnectError {
  return new ConnectError('Log in again.', Code.Unauthenticated);
}

/** A store (Redis, the database) didn't answer. The client retries. */
export function unavailable(): ConnectError {
  return new ConnectError(
    'The service is unavailable. Try again in a moment.',
    Code.Unavailable,
  );
}
