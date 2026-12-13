import { type Bytes, GiB, MiB } from './units.js';

/*
 * The tier table (docs/configuration.md, "Tiers and limits"). These are the
 * suggested values for the hosted clipboard.now, which the mock API uses too.
 * The open-source defaults are items of up to ITEM_MAX_SIZE (items.ts) and no
 * other limit, except one clipboard at a time for anonymous users; the API's
 * env schema brings them.
 */

export type TierName = 'anonymous' | 'free' | 'paid';

export interface TierLimits {
  /** LIMIT_<TIER>_MAX_ITEM_SIZE: the largest item, in encrypted bytes. */
  readonly maxItemSize: Bytes;
  /** LIMIT_<TIER>_CLIPBOARD_MAX_DEVICES: members in one clipboard. */
  readonly clipboardMaxDevices: number;
  /** LIMIT_<TIER>_MAX_CLIPBOARDS: clipboards a user is in at once. */
  readonly maxClipboards: number;
}

export const SUGGESTED_HOSTED_TIER_LIMITS: Readonly<
  Record<TierName, TierLimits>
> = {
  anonymous: {
    maxItemSize: 10 * MiB,
    clipboardMaxDevices: 3,
    maxClipboards: 1,
  },
  free: { maxItemSize: 100 * MiB, clipboardMaxDevices: 10, maxClipboards: 10 },
  paid: {
    maxItemSize: 10 * GiB,
    clipboardMaxDevices: 1000,
    maxClipboards: 100,
  },
};
