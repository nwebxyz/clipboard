import { Code, ConnectError } from '@connectrpc/connect';

/*
 * A bare resource_exhausted, with no detail, always means "rate limited"
 * (packages/proto/CLAUDE.md, rule 11; the error tables of docs/clipboards.md,
 * docs/items.md and docs/devices.md). What the person asked for (starting a
 * clipboard, joining with a code, Extend, New code, adding an item, a
 * download) ends on it, and the card says it's busy: the person tries again.
 * The tab's own background steps go again by themselves on the next
 * snapshot or reconnect, as for any other refusal.
 */

/** Whether `err` is a bare resource_exhausted: the API is rate limiting. */
export function isRateLimited(err: unknown): boolean {
  if (!(err instanceof ConnectError)) {
    return false;
  }
  return err.code === Code.ResourceExhausted && err.details.length === 0;
}
