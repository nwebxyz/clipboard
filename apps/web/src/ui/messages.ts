import { isRateLimited } from '../client/rateLimit.js';
import type { EngineState } from '../client/types.js';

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
