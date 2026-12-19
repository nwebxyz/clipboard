import type { Clipboard, Item } from '@clipboard/proto-gen';
import {
  type ActivityEntry,
  activityEntries,
  type ClipboardView,
} from '@clipboard/protocol';
import type { Clock } from './clock';
import { logViewer } from './snapshot';
import type { ClipboardState } from './types';

/*
 * What the activity log is built from (docs/clipboards.md): the last view of
 * each clipboard, kept across reconnects. Its lines are what changed between
 * two views. A view holds the snapshot and every server item the tab has seen
 * in it (each one's latest version), so items sent again after a reconnect
 * log nothing twice.
 */

export interface ClipboardLog {
  /** The lines a new snapshot adds, as `role` sees it; it becomes the last view. */
  snapshot(c: Clipboard, role: ClipboardState['role']): ActivityEntry[];
  /**
   * The lines the items seen now add, as `s` sees them; they join the last
   * view. Undefined when there is no view to compare with.
   */
  items(s: ClipboardState, seen: readonly Item[]): ActivityEntry[] | undefined;
  /** Whether it still logs: not closed, not forgotten, not only shown. */
  has(id: string): boolean;
  forget(id: string): void;
}

export function createClipboardLog(clock: Clock): ClipboardLog {
  const views = new Map<string, ClipboardView>();

  return {
    snapshot(c, role) {
      const prev = views.get(c.id);
      const view: ClipboardView = { clipboard: c, items: prev?.items ?? [] };
      views.set(c.id, view);
      const viewer = logViewer(role, c);
      return viewer ? activityEntries(prev, view, viewer, clock.now()) : [];
    },

    items(s, seen) {
      const id = s.clipboard.id;
      const prev = views.get(id);
      if (prev === undefined) {
        return undefined;
      }
      const merged = new Map(prev.items.map((i) => [i.id, i]));
      for (const i of seen) {
        merged.set(i.id, i);
      }
      const next = { clipboard: prev.clipboard, items: [...merged.values()] };
      views.set(id, next);
      const viewer = logViewer(s.role, s.clipboard);
      return viewer ? activityEntries(prev, next, viewer, clock.now()) : [];
    },

    has: (id) => views.has(id),
    forget: (id) => void views.delete(id),
  };
}
