import type { ClipboardKeyPair } from '@clipboard/crypto';
import type { Clipboard } from '@clipboard/proto-gen';
import type { ClipboardState } from './types.js';

/*
 * Where clipboards.ts and joining (joining/) meet: the hooks joining gives
 * clipboards.ts, and what joining may read and change there.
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
