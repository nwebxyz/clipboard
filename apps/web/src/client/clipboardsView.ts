import type { ClipboardKeyPair } from '@clipboard/crypto';
import type { Clipboard, Item } from '@clipboard/proto-gen';
import type { ActivityEntry } from '@clipboard/protocol';
import type { ClipboardState, ItemState } from './types';

/*
 * Where clipboards.ts meets joining (joining/) and items (items/): the hooks
 * they give clipboards.ts, and what each may read and change there.
 */

/** What joining adds to each clipboard's state, and does on each snapshot. */
export interface JoiningHooks {
  /** Adds this tab's own knowledge: check codes, warnings, its join. */
  decorate(s: ClipboardState): ClipboardState;
  /** After each snapshot is in the state (and after a closed one). */
  onSnapshot(s: ClipboardState): void;
  /** The clipboard left the state. */
  forget(id: string): void;
  /**
   * A snapshot of a clipboard the tab left or dismissed: whether it shows
   * again (a new invite into it).
   */
  reopens(c: Clipboard): boolean;
  /**
   * The clipboard closed and left the state while this tab waited for its
   * owner (`s`, as it was before): a card says so.
   */
  closedWaiting(s: ClipboardState): void;
  /**
   * Resolves once the downloads running in the clipboard have ended (items/),
   * undefined when none runs: a closed clipboard leaves the state only then.
   */
  downloadsDone(id: string): Promise<void> | undefined;
}

/** The parts that see every snapshot: owner and joiner joining, then items. */
export interface SnapshotParts {
  owner: Pick<JoiningHooks, 'decorate' | 'onSnapshot' | 'forget'> | undefined;
  joiner: Omit<JoiningHooks, 'downloadsDone'> | undefined;
  items:
    Pick<JoiningHooks, 'onSnapshot' | 'forget' | 'downloadsDone'> | undefined;
}

/** The hooks, from parts made after clipboards.ts: read on every call. */
export function joiningHooks(parts: () => SnapshotParts): JoiningHooks {
  return {
    decorate(s) {
      const { owner, joiner } = parts();
      const decorated = owner?.decorate(s) ?? s;
      return joiner?.decorate(decorated) ?? decorated;
    },
    onSnapshot(s) {
      const { owner, joiner, items } = parts();
      owner?.onSnapshot(s);
      joiner?.onSnapshot(s);
      items?.onSnapshot(s);
    },
    forget(id) {
      const { owner, joiner, items } = parts();
      owner?.forget(id);
      joiner?.forget(id);
      items?.forget(id);
    },
    reopens: (c) => parts().joiner?.reopens(c) ?? false,
    closedWaiting: (s) => parts().joiner?.closedWaiting(s),
    downloadsDone: (id) => parts().items?.downloadsDone(id),
  };
}

/** What joining reads and changes here. */
export interface ClipboardsView {
  find(id: string): ClipboardState | undefined;
  /** The owner key pair of a clipboard this tab owns and is open. Memory only. */
  ownerKeyPairOf(id: string): ClipboardKeyPair | undefined;
  /** This tab's member key pair for a clipboard it joins. Memory only. */
  memberKeyPairOf(id: string): ClipboardKeyPair | undefined;
  setMemberKeyPair(id: string, keyPair: ClipboardKeyPair): void;
  dropMemberKeyPair(id: string): void;
  /** Builds a clipboard's state again from its last snapshot. */
  refresh(id: string): void;
  /**
   * A card the tab puts up itself (a lookup's answer), not from the stream.
   * False when refused: a clipboard this tab owns, or one that closed on it.
   */
  show(c: Clipboard): boolean;
  /**
   * Drops a card: later snapshots of it are ignored until `show`, or until
   * one `reopens` it.
   */
  dismiss(id: string): void;
}

/** What items read and change here. */
export interface ItemsView {
  find(id: string): ClipboardState | undefined;
  /** The owner key pair of a clipboard this tab owns and is open. Memory only. */
  ownerKeyPairOf(id: string): ClipboardKeyPair | undefined;
  /**
   * Shows the clipboard's items. `seen` are the server's views of them, which
   * the log is built from: the lines are what changed since the last ones.
   */
  setItems(id: string, items: ItemState[], seen: readonly Item[]): void;
  /** Lines only this tab knows of: a member's own download. */
  appendLog(id: string, entries: ActivityEntry[]): void;
  /**
   * A call's answer says the clipboard has closed (REASON_CLOSED): it goes
   * as its closed snapshot would take it, which may not come.
   */
  dropClosed(id: string): void;
}
