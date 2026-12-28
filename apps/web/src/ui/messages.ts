import { LoginError, type LoginErrorReason } from '../client/login';
import { isRateLimited } from '../client/rateLimit';
import type { EngineState } from '../client/types';
import { t } from '../i18n';
import { type Message, messageOf } from '../i18n/message';
import { hasPasteShortcut, pasteShortcut } from '../platform/systemClipboard';
import { formatSize } from './format';
import { sizeLimitsOf } from './sizeLimits';

/*
 * Messages more than one part of the page shows, in the words apps/web's
 * CLAUDE.md fixes for them. Each is worded when it's shown (`Message`).
 */

/** The API rate limited something the person asked for: they try again. */
export const BUSY_MESSAGE = messageOf('message.busy');

/** Anonymous creation is off (create_disabled, or REASON_LOGIN_REQUIRED). */
export const CREATE_DISABLED_MESSAGE = messageOf('message.createDisabled');

/** The clipboard has as many devices as it can have (REASON_FULL). */
export const FULL_MESSAGE = messageOf('message.clipboardFull');

/** The API refused this network (REASON_IP_BLOCKED). */
export const BLOCKED_MESSAGE = messageOf('message.blocked');

/**
 * The API refused the stream for too many streams on this network
 * (StreamError REASON_STREAM_LIMIT); the engine tries again, backing off.
 */
export const NETWORK_BUSY_MESSAGE = messageOf('message.networkBusy');

/** The stream ended and the engine is opening the next one. */
export const RECONNECTING_MESSAGE = messageOf('message.reconnecting');

/**
 * The API refused this tab's login token, though it was renewed before it
 * went (docs/devices.md, "Errors the client acts on").
 */
export const LOGIN_REFUSED_MESSAGE = messageOf('message.loginRefused');

/** An email login's address isn't one, or isn't the sign-in link's. */
export const INVALID_EMAIL_MESSAGE = messageOf('loginFailed.invalidEmail');

/** Paste clipboard found nothing on the system clipboard. */
export const CLIPBOARD_EMPTY_MESSAGE = messageOf('message.clipboardEmpty');

/** Paste clipboard couldn't read the system clipboard: another way to paste. */
export function readFailedMessage(): Message {
  return hasPasteShortcut()
    ? messageOf('message.readFailedShortcut', { shortcut: pasteShortcut() })
    : messageOf('message.readFailed');
}

const LOGIN_FAILED_MESSAGE = messageOf('failed.logIn');

/** Why a login didn't finish, by the login's reason; `cancelled` says nothing. */
const LOGIN_FAILURES: Record<LoginErrorReason, Message | null> = {
  cancelled: null,
  'popup-blocked': messageOf('loginFailed.popupBlocked'),
  'account-exists': messageOf('loginFailed.accountExists'),
  'invalid-email': INVALID_EMAIL_MESSAGE,
  'too-many-requests': messageOf('loginFailed.tooManyRequests'),
  failed: LOGIN_FAILED_MESSAGE,
};

/**
 * What to say when a login didn't finish, or null when the person closed
 * its window themselves.
 */
export function loginFailureMessage(err: unknown): Message | null {
  if (err instanceof LoginError) {
    return LOGIN_FAILURES[err.reason];
  }
  return LOGIN_FAILURES.failed;
}

/**
 * What to say when a sign-in link didn't go: the address, too many links,
 * or try again.
 */
export function linkFailureMessage(err: unknown): Message {
  if (
    err instanceof LoginError &&
    (err.reason === 'invalid-email' || err.reason === 'too-many-requests')
  ) {
    return LOGIN_FAILURES[err.reason] ?? LINK_NOT_SENT_MESSAGE;
  }
  return LINK_NOT_SENT_MESSAGE;
}

const LINK_NOT_SENT_MESSAGE = messageOf('failed.sendLink');

/**
 * What the link page says when the email it asked for didn't log in: not
 * the email the link went to, or why else.
 */
export function linkLoginFailureMessage(err: unknown): Message {
  if (err instanceof LoginError && err.reason === 'invalid-email') {
    return messageOf('loginFailed.wrongEmail');
  }
  return loginFailureMessage(err) ?? LOGIN_FAILED_MESSAGE;
}

/** The page couldn't start: it has no app to show (startPage). */
export const START_FAILED_MESSAGE = messageOf('message.startFailed');

/**
 * What to say when something the person asked for failed: the busy message
 * when the API rate limited it, else `otherwise`. Nothing retries it: the
 * button stays usable.
 */
export function failureMessage(err: unknown, otherwise: Message): Message {
  return isRateLimited(err) ? BUSY_MESSAGE : otherwise;
}

/**
 * Over the stream's max_item_size: an item that failed as too-large on a
 * card, or a text or secret whose pop-up couldn't send it. `size` is its
 * encrypted size: an account is worth naming only when it would send that
 * much (Limits.login_max_item_size). The drop zone says more (TooLarge.tsx).
 */
export function tooLargeMessage(
  s: Pick<EngineState, 'limits' | 'user' | 'loginAvailable'>,
  size: bigint,
): Message {
  const { max, loginMax } = sizeLimitsOf(s);
  if (max === undefined) {
    return messageOf('message.fileTooLarge');
  }
  return {
    say: () =>
      loginMax !== undefined && size <= loginMax
        ? t('message.fileTooLargeNeedsAccount', { size: formatSize(max) })
        : t('message.fileTooLargeFor', { size: formatSize(loginMax ?? max) }),
  };
}

/**
 * At the clipboard limit (REASON_CLIPBOARD_LIMIT): anonymous, already in a
 * clipboard; signed in, the limit from the stream.
 */
export function clipboardLimitMessage(
  s: Pick<EngineState, 'user' | 'limits'>,
): Message {
  if (s.user === null) {
    return messageOf('message.clipboardLimitAnonymous');
  }
  const max = s.limits?.maxClipboards;
  return max === undefined
    ? messageOf('message.clipboardLimitUnknown')
    : messageOf('message.clipboardLimit', { count: max });
}
