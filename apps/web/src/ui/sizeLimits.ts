import { encryptedSizeOf } from '../client/items/outgoing';
import type { EngineState, NewItem } from '../client/types';

/*
 * How large an item may be, from the stream's Limits: what this caller may
 * send now, and what a login would allow. The page has no number of its own:
 * before the first Limits it knows none.
 */

export interface SizeLimits {
  /** Limits.max_item_size. Undefined: not known yet, or unlimited. */
  max: bigint | undefined;
  /**
   * Limits.login_max_item_size, when this page offers a login: logged out,
   * with login on. It's always more than `max`.
   */
  loginMax: bigint | undefined;
}

export function sizeLimitsOf(
  s: Pick<EngineState, 'limits' | 'user' | 'loginAvailable'>,
): SizeLimits {
  return {
    max: s.limits?.maxItemSize,
    loginMax:
      s.user === null && s.loginAvailable
        ? s.limits?.loginMaxItemSize
        : undefined,
  };
}

/** Whether a login would let at least one of `items` be sent. */
export function loginSends(
  items: readonly NewItem[],
  { loginMax }: SizeLimits,
): boolean {
  return (
    loginMax !== undefined &&
    items.some((n) => BigInt(encryptedSizeOf(n)) <= loginMax)
  );
}
