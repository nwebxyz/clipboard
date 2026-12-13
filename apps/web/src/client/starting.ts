import type { Event_Limits } from '@clipboard/proto-gen';
import { encryptedSizeOf } from './items/outgoing.js';
import type { NewItem } from './types.js';

/*
 * Whether a start would send anything. A start whose every item is over the
 * stream's max_item_size would make a clipboard for nothing: for an anonymous
 * user, the only one they may be in, and a record on the API (CLAUDE.md, rule
 * 11). It's refused before CreateClipboard. When only some are over, the
 * clipboard starts and just those fail, as too-large (items/send.ts).
 */

export type StartErrorReason = 'too-large';

const START_MESSAGES: Record<StartErrorReason, string> = {
  'too-large': 'Every item is over the largest size that can be sent.',
};

/** Why `startClipboard` didn't start one: nothing was sent. */
export class StartError extends Error {
  constructor(readonly reason: StartErrorReason) {
    super(START_MESSAGES[reason]);
    this.name = 'StartError';
  }
}

/**
 * Whether every one of `items` is over `limits.maxItemSize`, encrypted. False
 * while the limit isn't known, and for no items.
 */
export function allTooLarge(
  items: readonly NewItem[],
  limits: Event_Limits | null,
): boolean {
  const max = limits?.maxItemSize;
  if (max === undefined || items.length === 0) return false;
  return items.every((n) => BigInt(encryptedSizeOf(n)) > max);
}
