import { LoginError, type LoginErrorReason } from '../client/login';
import { isRateLimited } from '../client/rateLimit';
import type { EngineState } from '../client/types';
import { hasPasteShortcut, pasteShortcut } from '../platform/systemClipboard';
import { formatSize } from './format';
import { sizeLimitsOf } from './sizeLimits';

/*
 * Messages more than one part of the page shows, in the words apps/web's
 * CLAUDE.md fixes for them.
 */

/** The API rate limited something the person asked for: they try again. */
export const BUSY_MESSAGE = 'Too busy right now. Try again in a moment.';

/** Anonymous creation is off (create_disabled, or REASON_LOGIN_REQUIRED). */
export const CREATE_DISABLED_MESSAGE =
  'Anonymous sharing is temporarily unavailable. Log in to continue.';

/** The clipboard has as many devices as it can have (REASON_FULL). */
export const FULL_MESSAGE = 'This clipboard is full';

/** The API refused this network (REASON_IP_BLOCKED). */
export const BLOCKED_MESSAGE = 'Access from your network is blocked.';

/**
 * The API refused the stream for too many streams on this network
 * (StreamError REASON_STREAM_LIMIT); the engine tries again, backing off.
 */
export const NETWORK_BUSY_MESSAGE =
  'This network is busy. Trying again in a moment.';

/** The stream ended and the engine is opening the next one. */
export const RECONNECTING_MESSAGE = 'Reconnecting…';

/**
 * The API refused this tab's login token, though it was renewed before it
 * went (docs/devices.md, "Errors the client acts on").
 */
export const LOGIN_REFUSED_MESSAGE =
  'Your login was refused. Log out, then log in again.';

/** An email login's address isn't one, or isn't the sign-in link's. */
export const INVALID_EMAIL_MESSAGE = 'Enter a valid email address.';

/** Paste clipboard couldn't read the system clipboard: another way to paste. */
export function readFailedMessage(): string {
  const instead = hasPasteShortcut()
    ? `Press ${pasteShortcut()} instead.`
    : 'Choose Text and paste it there.';
  return `Couldn't read your clipboard. ${instead}`;
}

const LOGIN_FAILED_MESSAGE = "Couldn't log in. Try again.";

/** Why a login didn't finish, by the login's reason; `cancelled` says nothing. */
const LOGIN_FAILURES: Record<LoginErrorReason, string | null> = {
  cancelled: null,
  'popup-blocked':
    'Your browser blocked the login window. Allow pop-ups for this site, then try again.',
  'account-exists':
    'This email already logs in another way. Log in that way instead.',
  'invalid-email': INVALID_EMAIL_MESSAGE,
  'too-many-requests': 'Too many sign-in emails. Try again later.',
  failed: LOGIN_FAILED_MESSAGE,
};

/**
 * What to say when a login didn't finish, or null when the person closed
 * its window themselves.
 */
export function loginFailureMessage(err: unknown): string | null {
  if (err instanceof LoginError) {
    return LOGIN_FAILURES[err.reason];
  }
  return LOGIN_FAILURES.failed;
}

/**
 * What to say when a sign-in link didn't go: the address, too many links,
 * or try again.
 */
export function linkFailureMessage(err: unknown): string {
  if (
    err instanceof LoginError &&
    (err.reason === 'invalid-email' || err.reason === 'too-many-requests')
  ) {
    return LOGIN_FAILURES[err.reason] ?? LINK_NOT_SENT_MESSAGE;
  }
  return LINK_NOT_SENT_MESSAGE;
}

const LINK_NOT_SENT_MESSAGE = "Couldn't send the link. Try again.";

/**
 * What the link page says when the email it asked for didn't log in: not
 * the email the link went to, or why else.
 */
export function linkLoginFailureMessage(err: unknown): string {
  if (err instanceof LoginError && err.reason === 'invalid-email') {
    return 'Enter the email this link was sent to.';
  }
  return loginFailureMessage(err) ?? LOGIN_FAILED_MESSAGE;
}

/** The page couldn't start: it has no app to show (startPage). */
export const START_FAILED_MESSAGE =
  "Couldn't start in this browser. Reload the page to try again.";

/**
 * What to say when something the person asked for failed: the busy message
 * when the API rate limited it, else `otherwise`. Nothing retries it: the
 * button stays usable.
 */
export function failureMessage(err: unknown, otherwise: string): string {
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
): string {
  const { max, loginMax } = sizeLimitsOf(s);
  if (max === undefined) {
    return 'This file is too big to send.';
  }
  return loginMax !== undefined && size <= loginMax
    ? `Files over ${formatSize(max)} need an account`
    : `Files over ${formatSize(loginMax ?? max)} can't be sent.`;
}

/**
 * At the clipboard limit (REASON_CLIPBOARD_LIMIT): anonymous, already in a
 * clipboard; signed in, the limit from the stream.
 */
export function clipboardLimitMessage(
  s: Pick<EngineState, 'user' | 'limits'>,
): string {
  if (s.user === null) {
    return "You're already in a clipboard.";
  }
  const max = s.limits?.maxClipboards;
  if (max === undefined) {
    return "You're in as many clipboards as you can be. Leave or close one first.";
  }
  const howMany = max === 1 ? 'one clipboard' : `${max} clipboards`;
  return `You can be in ${howMany} at a time. Leave or close one first.`;
}
