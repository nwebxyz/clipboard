import {
  bytesEqual,
  generateClipboardKeyPair,
  keyCommitment,
} from '@clipboard/crypto';
import {
  type Clipboard,
  Clipboard_State,
  Clipboard_Viewer,
} from '@clipboard/proto-gen';
import type { ClipboardsView } from '../clipboardsView';
import type { ClipboardState } from '../types';
import type { Attempt, Attempts } from './attempts';
import type { JoinRecord } from './records';
import type { Account } from './trust';

/* The start of an own device's join by itself (account.ts). */

/** A clipboard of the account that another device owns, that this tab isn't in. */
export function eligible(
  account: Account,
  s: ClipboardState | undefined,
): s is ClipboardState {
  if (s === undefined || !account.loggedIn()) {
    return false;
  }
  const c = s.clipboard;
  const viewer =
    c.viewer === Clipboard_Viewer.NONE || c.viewer === Clipboard_Viewer.MEMBER;
  return (
    s.role === 'none' &&
    viewer &&
    c.onAccount &&
    c.state === Clipboard_State.OPEN &&
    c.owner !== undefined &&
    c.owner.deviceId !== account.deviceId()
  );
}

/**
 * How an attempt starts. `ownerKey`: the owner device's signing key, for the
 * code. `changed`: its key changed or didn't check out (its user's code join
 * only: the card keeps the warning).
 */
export interface How {
  ownerKey: Uint8Array;
  changed?: boolean;
}

export interface StartDeps {
  view: ClipboardsView;
  attempts: Attempts;
  account: Account;
  /** Called right before the attempt begins, with no wait in between. */
  beginning(id: string): void;
}

/**
 * A fresh key pair and the attempt for it, begun unless the card changed
 * meanwhile (then undefined).
 */
export async function prepare(
  deps: StartDeps,
  id: string,
  c: Clipboard,
  how: How,
): Promise<Attempt | undefined> {
  const { view, attempts, account } = deps;
  const made = await generateClipboardKeyPair();
  const commitment = await keyCommitment(id, made.publicKey);
  const now = view.find(id);
  const same =
    eligible(account, now) &&
    bytesEqual(now.clipboard.ownerPublicKey, c.ownerPublicKey);
  if (!same || attempts.get(id)?.record) {
    return undefined;
  }
  const keys = { owner: how.ownerKey, member: account.signingPublicKey() };
  const record: JoinRecord = {
    clipboardId: id,
    keyPair: made,
    ownerPublicKey: new Uint8Array(c.ownerPublicKey),
    signingKeys: keys,
  };
  const attempt: Attempt = {
    kind: 'account',
    commitment,
    view: how.changed
      ? { phase: 'committing', warning: 'key-changed' }
      : { phase: 'committing' },
    reveal: 'idle',
    accepting: false,
  };
  deps.beginning(id);
  attempts.begin(id, attempt, record);
  return attempt;
}
