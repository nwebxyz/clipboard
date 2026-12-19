import { timestampMs } from '@bufbuild/protobuf/wkt';
import type { Clock } from './clock';
import type { Store } from './store';
import type { ClipboardState, EngineState } from './types';

/*
 * The clipboards the engine state shows, newest first: each sorts by when it
 * started, or, until a snapshot says when (a lookup doesn't), when this tab
 * first saw it. clipboards.ts decides what they hold; here they're only kept
 * in order.
 */

export interface Cards {
  all(): readonly ClipboardState[];
  find(id: string): ClipboardState | undefined;
  /** Adds or replaces a card, in its place. */
  put(next: ClipboardState): void;
  /** Takes off every card `drop` picks. */
  remove(drop: (id: string) => boolean): void;
}

export function createCards(store: Store<EngineState>, clock: Clock): Cards {
  /** Where each clipboard sorts: when it started, or was first seen. */
  const order = new Map<string, number>();
  const at = (c: ClipboardState) => order.get(c.clipboard.id) ?? 0;

  return {
    all: () => store.get().clipboards,
    find: (id) => store.get().clipboards.find((c) => c.clipboard.id === id),

    put(next) {
      const id = next.clipboard.id;
      const created = next.clipboard.createdAt;
      if (created) {
        order.set(id, timestampMs(created));
      } else if (!order.has(id)) {
        order.set(id, clock.now());
      }
      store.update((s) => ({
        ...s,
        clipboards: [
          ...s.clipboards.filter((c) => c.clipboard.id !== id),
          next,
        ].sort((a, b) => at(b) - at(a)),
      }));
    },

    remove(drop) {
      const gone = store.get().clipboards.filter((c) => drop(c.clipboard.id));
      if (gone.length === 0) {
        return;
      }
      for (const c of gone) {
        order.delete(c.clipboard.id);
      }
      store.update((s) => ({
        ...s,
        clipboards: s.clipboards.filter((c) => !drop(c.clipboard.id)),
      }));
    },
  };
}
