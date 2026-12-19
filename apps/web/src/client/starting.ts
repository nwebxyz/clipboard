import { STREAM_OPEN_WAIT } from '@clipboard/config';
import type { Event_Limits } from '@clipboard/proto-gen';
import type { Clock } from './clock';
import { encryptedSizeOf } from './items/outgoing';
import type { StreamReady } from './ready';
import type { Store } from './store';
import type { EngineState, NewItem } from './types';

/*
 * Whether a start would send anything. A start whose every item is over the
 * stream's max_item_size would make a clipboard for nothing: for an anonymous
 * user, the only one they may be in, and a record on the API (CLAUDE.md, rule
 * 11). It's refused before CreateClipboard. When only some are over, the
 * clipboard starts and just those fail, as too-large (items/send.ts).
 *
 * The limit comes with the stream's first Limits event, right after
 * `connected` (docs/clipboards.md): a start asked before then (a drop as the
 * page loads) waits for it.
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
  if (max === undefined || items.length === 0) {
    return false;
  }
  return items.every((n) => BigInt(encryptedSizeOf(n)) > max);
}

export interface StartLimitsDeps {
  store: Store<EngineState>;
  ready: Pick<StreamReady, 'streamId'>;
  clock: Clock;
}

/**
 * The stream's limits, for a start to check against: at once when the first
 * Limits event has come. Before that, once the stream is open (failing as a
 * start would when it doesn't open) and its Limits event has come, at most
 * STREAM_OPEN_WAIT later. Null when none comes by then or the engine stops:
 * the start goes on unchecked, and an item too large still fails by itself.
 */
export async function startLimits(
  deps: StartLimitsDeps,
): Promise<Event_Limits | null> {
  const known = deps.store.get().limits;
  if (known !== null) {
    return known;
  }
  await deps.ready.streamId();
  return new Promise((resolve) => {
    const settle = () => {
      const s = deps.store.get();
      if (s.limits === null && s.connection !== 'stopped') {
        return;
      }
      unsubscribe();
      deps.clock.clearTimeout(timer);
      resolve(s.limits);
    };
    const unsubscribe = deps.store.subscribe(settle);
    const timer = deps.clock.setTimeout(() => {
      unsubscribe();
      resolve(deps.store.get().limits);
    }, STREAM_OPEN_WAIT);
    settle();
  });
}
