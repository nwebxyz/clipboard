import { isRateLimited } from '../client/rateLimit.js';
import type { EngineState } from '../client/types.js';
import { formatSize } from './format.js';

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
 * card, or a start the engine refused because every item was
 * (`StartError`). Anonymous with login available, an account sends more.
 */
export function tooLargeMessage(
  s: Pick<EngineState, 'limits' | 'user' | 'loginAvailable'>,
): string {
  const max = s.limits?.maxItemSize;
  if (max === undefined) return 'This file is too big to send.';
  const size = formatSize(max);
  return s.user === null && s.loginAvailable
    ? `Files over ${size} need an account`
    : `Files over ${size} can't be sent.`;
}

/**
 * At the clipboard limit (REASON_CLIPBOARD_LIMIT): anonymous, already in a
 * clipboard; signed in, the limit from the stream.
 */
export function clipboardLimitMessage(
  s: Pick<EngineState, 'user' | 'limits'>,
): string {
  if (s.user === null) return "You're already in a clipboard.";
  const max = s.limits?.maxClipboards;
  if (max === undefined) {
    return "You're in as many clipboards as you can be. Leave or close one first.";
  }
  const howMany = max === 1 ? 'one clipboard' : `${max} clipboards`;
  return `You can be in ${howMany} at a time. Leave or close one first.`;
}
