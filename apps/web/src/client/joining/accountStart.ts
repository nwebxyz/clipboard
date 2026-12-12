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
import type { ClipboardsView } from '../clipboardsView.js';
import type { ClipboardState } from '../types.js';
import type { Attempt, Attempts, TrustAsk } from './attempts.js';
import type { JoinRecord } from './records.js';
import { type Account, listedName } from './trust.js';

/* The start of an own device's join by itself (account.ts). */

/** A clipboard of the account that another device owns, that this tab isn't in. */
export function eligible(
  account: Account,
  s: ClipboardState | undefined,
): s is ClipboardState {
  if (s === undefined || !account.loggedIn()) return false;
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

/** How an attempt starts. `changed`: the owner's key changed or didn't check out. */
export interface How {
  signed: boolean;
  ownerKey: Uint8Array;
  clicked: boolean;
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
  if (!same || attempts.get(id)?.record) return undefined;
  const keys = { owner: how.ownerKey, member: account.signingPublicKey() };
  const ownerId = c.owner?.deviceId ?? '';
  const trust: TrustAsk = {
    owner: {
      deviceId: ownerId,
      name: listedName(account, ownerId, c.owner?.info?.name ?? ''),
    },
    keys,
  };
  const record: JoinRecord = {
    clipboardId: id,
    keyPair: made,
    ownerPublicKey: new Uint8Array(c.ownerPublicKey),
    decidedByUser: how.clicked,
    checkedBySignature: how.signed,
    signingKeys: keys,
  };
  const attempt: Attempt = {
    kind: 'account',
    ...(how.signed ? {} : { trust }),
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
