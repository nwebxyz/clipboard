import { isRateLimited } from '../client/rateLimit.js';

/*
 * Messages more than one part of the page shows, in the words apps/web's
 * CLAUDE.md fixes for them.
 */

/** The API rate limited something the person asked for: they try again. */
export const BUSY_MESSAGE = 'Too busy right now. Try again in a moment.';

/** Anonymous creation is off (create_disabled, or REASON_LOGIN_REQUIRED). */
export const CREATE_DISABLED_MESSAGE =
  'Anonymous sharing is temporarily unavailable. Log in to continue.';

/** The API refused this network (REASON_IP_BLOCKED). */
export const BLOCKED_MESSAGE = 'Access from your network is blocked.';

/**
 * What to say when something the person asked for failed: the busy message
 * when the API rate limited it, else `otherwise`. Nothing retries it: the
 * button stays usable.
 */
export function failureMessage(err: unknown, otherwise: string): string {
  return isRateLimited(err) ? BUSY_MESSAGE : otherwise;
}
