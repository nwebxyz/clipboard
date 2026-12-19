import type { ClipboardKeyPair } from '@clipboard/crypto';
import { type Clipboard, Clipboard_State } from '@clipboard/proto-gen';
import { roleOf } from './snapshot';
import type { ClipboardState } from './types';

/*
 * The tab's clipboard key pairs, in memory only, and which clipboards it owns.
 *
 * Ownership is decided here, never by a snapshot's `viewer`: the tab owns a
 * clipboard only when it made it (the CreateClipboard response) or adopted it
 * (an owner snapshot matching a pending create's key pair), and only once.
 * Its role is `owner` only then. A snapshot whose viewer disagrees is not
 * taken, and a closed clipboard stays closed: the server can't make up a
 * clipboard this tab owns, or bring one back (docs/transfer-protocol.md, "What
 * a dishonest server can try"). Owner and member key pairs live apart, so a
 * joining tab's key pair is never taken for an owner's.
 */

export interface Keyring {
  /** The owner key pair of an open clipboard this tab owns. */
  ownerKeyPairOf(id: string): ClipboardKeyPair | undefined;
  /** This tab's member key pair for a clipboard it joins. */
  memberKeyPairOf(id: string): ClipboardKeyPair | undefined;
  setMemberKeyPair(id: string, keyPair: ClipboardKeyPair): void;
  dropMemberKeyPair(id: string): void;
  /** Whether the tab may still own it: never owned, never closed. */
  mayOwn(id: string): boolean;
  /** Takes ownership, once. False when it may not. */
  own(id: string, keyPair: ClipboardKeyPair): boolean;
  /** Whether it holds a key pair for the clipboard, owner or member. */
  holds(id: string): boolean;
  /** Every clipboard it holds a key pair for. */
  heldIds(): string[];
  isClosed(id: string): boolean;
  /** Whether a card of its own may go up: not owned now, never closed. */
  mayShow(id: string): boolean;
  /** A snapshot closed it: its key pairs go, and it never opens again here. */
  close(id: string): void;
  /** Drops its key pairs. An owned clipboard can't be owned again. */
  forget(id: string): void;
  /**
   * The tab's role in a snapshot: `owner` only for a clipboard it owns,
   * whatever the snapshot's viewer says. Undefined when the snapshot can't be
   * taken: an open one whose viewer disagrees with what the tab knows.
   */
  roleIn(
    c: Clipboard,
    existing: ClipboardState | undefined,
  ): ClipboardState['role'] | undefined;
}

export function createKeyring(): Keyring {
  /** Owner key pairs of the open clipboards this tab owns. */
  const ownerKeys = new Map<string, ClipboardKeyPair>();
  /** Member key pairs of the clipboards this tab joins. */
  const memberKeys = new Map<string, ClipboardKeyPair>();
  /** Every clipboard this tab ever owned. */
  const owned = new Set<string>();
  /** Clipboards a snapshot closed. */
  const closed = new Set<string>();

  const mayOwn = (id: string) => !owned.has(id) && !closed.has(id);

  return {
    ownerKeyPairOf: (id) => ownerKeys.get(id),
    memberKeyPairOf: (id) => memberKeys.get(id),
    setMemberKeyPair: (id, keyPair) => void memberKeys.set(id, keyPair),
    dropMemberKeyPair: (id) => void memberKeys.delete(id),
    mayOwn,

    own(id, keyPair) {
      if (!mayOwn(id)) {
        return false;
      }
      owned.add(id);
      ownerKeys.set(id, keyPair);
      return true;
    },

    holds: (id) => ownerKeys.has(id) || memberKeys.has(id),
    heldIds: () => [...new Set([...ownerKeys.keys(), ...memberKeys.keys()])],
    isClosed: (id) => closed.has(id),
    mayShow: (id) => !ownerKeys.has(id) && !closed.has(id),

    close(id) {
      closed.add(id);
      ownerKeys.delete(id);
      memberKeys.delete(id);
    },

    forget(id) {
      ownerKeys.delete(id);
      memberKeys.delete(id);
    },

    roleIn(c, existing) {
      const owner = ownerKeys.has(c.id);
      const says = roleOf(c, existing);
      if (owner === (says === 'owner')) {
        return says;
      }
      if (c.state !== Clipboard_State.CLOSED) {
        return undefined;
      }
      // A close counts whoever it names: the tab keeps its own role.
      return owner ? 'owner' : (existing?.role ?? 'none');
    },
  };
}
