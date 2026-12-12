import {
  bytesEqual,
  generateClipboardKeyPair,
  keyCommitment,
  verifyOwnerKey,
} from '@clipboard/crypto';
import {
  type Clipboard,
  Clipboard_State,
  Clipboard_Viewer,
  MemberState,
} from '@clipboard/proto-gen';
import { joinerMayAutoStart } from '@clipboard/protocol';
import type { ClipboardsView } from '../clipboardsView.js';
import type { ClipboardState, JoinView } from '../types.js';
import type { Attempt, Attempts, TrustAsk } from './attempts.js';
import type { JoinRecord, Records } from './records.js';
import { type Account, listedName, standingOf } from './trust.js';

/*
 * An own device joining the account's clipboards by itself (docs/joining.md,
 * "My devices"). Each clipboard of the account that another device owns shows
 * here with viewer NONE, and the tab decides, from its own trusted list:
 *
 * - The owner device is trusted, and its signature on the clipboard key checks
 *   out against the trusted key (never one the API lists): it joins with no
 *   click, and signs its own key. Checked by signature, it doesn't count
 *   toward the joiner limit.
 * - The trusted list has another key for that device ID, or the signature
 *   doesn't check out: the card shows the `key-changed` warning, and nothing
 *   starts by itself. Show check code runs the exchange the way a new device
 *   does (docs/transfer-protocol.md, "A changed key").
 * - Not trusted: it requests, unsigned, within the joiner limit
 *   (`joinerMayAutoStart`, shared with invites), else on Show check code.
 *   The code covers both long-term signing keys: the owner's as the account's
 *   device list has it, and its own. Trust <owner device> trusts that kept
 *   key, only on its user's press.
 *
 * The owner inactive, the card waits ("Open clipboard.now on <device>") and
 * tries again once it's active. Any other ending (rejected, removed, another
 * tab) never starts again by itself, only on its user's click.
 */

export interface AccountJoinsDeps {
  records: Records;
  view: ClipboardsView;
  attempts: Attempts;
  account: Account;
}

export interface AccountJoins {
  /** What a card shows before its attempt starts, if anything. */
  viewOf(id: string): JoinView | undefined;
  /** Whether Show check code on this card is an own-device join's. */
  handles(id: string): boolean;
  onSnapshot(s: ClipboardState): void;
  /** Decides every card again: the trusted list, device list or limit changed. */
  reconsider(): void;
  forget(id: string): void;
  /** Starts the exchange on its user's click. */
  showCheckCode(id: string): Promise<void>;
  /** Trust <owner device>: trusts the owner key the code was made with. */
  trustOwner(id: string): Promise<void>;
}

const NOT_LISTED_MESSAGE =
  "The owner device isn't in My devices yet. Try again in a moment.";

/** How an attempt starts. `changed`: the owner's key changed or didn't check out. */
interface How {
  signed: boolean;
  ownerKey: Uint8Array;
  clicked: boolean;
  changed?: boolean;
}

export function createAccountJoins(deps: AccountJoinsDeps): AccountJoins {
  const { records, view, attempts, account } = deps;
  /** Cards of the account's clipboards this tab saw. */
  const seen = new Set<string>();
  /** What a card shows before an attempt: waiting, a warning, or a click. */
  const before = new Map<string, JoinView>();
  /** One decision per card at a time; one asked for meanwhile runs after. */
  const running = new Map<string, Promise<void>>();
  const again = new Set<string>();

  /** A clipboard of the account that another device owns, that this tab isn't in. */
  function eligible(s: ClipboardState | undefined): s is ClipboardState {
    if (s === undefined || !account.loggedIn()) return false;
    const c = s.clipboard;
    const viewer =
      c.viewer === Clipboard_Viewer.NONE ||
      c.viewer === Clipboard_Viewer.MEMBER;
    return (
      s.role === 'none' &&
      viewer &&
      c.onAccount &&
      c.state === Clipboard_State.OPEN &&
      c.owner !== undefined &&
      c.owner.deviceId !== account.deviceId()
    );
  }

  function show(id: string, next: JoinView | undefined) {
    if (next === undefined ? before.delete(id) : before.set(id, next)) {
      view.refresh(id);
    }
  }

  /** Only waiting for its owner restarts by itself. */
  const restarts = (a: Attempt) =>
    a.kind === 'account' &&
    a.record === undefined &&
    a.view.error === 'owner-inactive';

  /** A fresh key pair and the attempt for it, begun unless the card changed. */
  async function prepare(
    id: string,
    c: Clipboard,
    how: How,
  ): Promise<Attempt | undefined> {
    const made = await generateClipboardKeyPair();
    const commitment = await keyCommitment(id, made.publicKey);
    const now = view.find(id);
    const same =
      eligible(now) &&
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
    before.delete(id);
    attempts.begin(id, attempt, record);
    return attempt;
  }

  async function start(id: string, c: Clipboard, how: How) {
    const counted = !how.signed && !how.clicked;
    // A start no click began holds its place while its key pair is made.
    const release = counted ? records.reserve() : () => {};
    const attempt = await prepare(id, c, how).finally(release);
    // Changed meanwhile: decided again from what it shows now.
    if (attempt === undefined) return void again.add(id);
    view.refresh(id);
    try {
      await attempts.commit(id, attempt);
    } catch (err) {
      // Not a refusal the card shows: it starts again on a click.
      attempts.setView(id, attempt, { phase: 'needs-click' });
      throw err;
    }
  }

  async function decide(id: string, clicked: boolean): Promise<void> {
    const s = view.find(id);
    if (!eligible(s)) {
      show(id, undefined);
      if (clicked) throw new Error('Nothing to join here.');
      return;
    }
    const c = s.clipboard;
    const attempt = attempts.get(id);
    if (attempt?.record) return;
    if (attempt && !clicked && !restarts(attempt)) return;
    if (c.ownerState !== MemberState.ACTIVE) {
      return show(id, { phase: 'ended', error: 'owner-inactive' });
    }
    // An owner key it already joined under another ID: the owner's signature
    // doesn't cover the ID, so it may be replayed. A click, not by itself.
    if (!clicked && records.ownerKeyInUse(id, c.ownerPublicKey)) {
      return show(id, { phase: 'needs-click' });
    }
    const ownerId = c.owner?.deviceId ?? '';
    const standing = standingOf(account, ownerId);
    if (standing.state === 'trusted') {
      const signed = await verifyOwnerKey(
        standing.key,
        c.ownerKeySignature ?? new Uint8Array(),
        ownerId,
        c.ownerPublicKey,
      );
      if (signed) {
        return start(id, c, { signed: true, ownerKey: standing.key, clicked });
      }
    }
    // Another key, or a signature that didn't check out: trusted again only
    // the way a new device is, on a click.
    const changed = standing.state !== 'new';
    if (changed && !clicked) {
      return show(id, { phase: 'needs-click', warning: 'key-changed' });
    }
    // Not listed yet: decided again when "My devices" comes.
    if (standing.key === undefined) {
      if (clicked) throw new Error(NOT_LISTED_MESSAGE);
      return;
    }
    if (!clicked && !joinerMayAutoStart(records.joinAttempts())) {
      return show(id, { phase: 'needs-click' });
    }
    await start(id, c, {
      signed: false,
      ownerKey: standing.key,
      clicked,
      changed,
    });
  }

  function reconsider() {
    for (const id of seen) consider(id);
  }
  // A decision anywhere (an invite's included) may free the limit.
  records.onDecided(reconsider);

  /** Runs a decision; one asked for meanwhile runs after it. */
  function track(id: string, run: Promise<void>): Promise<void> {
    const done: Promise<void> = run
      .catch(() => undefined)
      .finally(() => {
        if (running.get(id) === done) running.delete(id);
        if (again.delete(id)) consider(id);
      });
    running.set(id, done);
    return run;
  }

  function consider(id: string) {
    if (running.has(id)) return void again.add(id);
    void track(id, decide(id, false));
  }

  return {
    viewOf: (id) => before.get(id),

    handles: (id) =>
      before.has(id) ||
      attempts.get(id)?.kind === 'account' ||
      eligible(view.find(id)),

    onSnapshot(s) {
      const id = s.clipboard.id;
      if (!eligible(s) && !seen.has(id)) return;
      seen.add(id);
      consider(id);
    },

    reconsider,

    forget(id) {
      seen.delete(id);
      before.delete(id);
    },

    async showCheckCode(id) {
      await running.get(id);
      await track(id, decide(id, true));
    },

    async trustOwner(id) {
      const attempt = attempts.get(id);
      const prompt = attempt?.view.trustOwnerPrompt;
      const ask = attempt?.trust;
      if (attempt === undefined || prompt === undefined || ask === undefined) {
        throw new Error('Nothing to trust here.');
      }
      await account.trust({
        deviceId: ask.owner.deviceId,
        signingPublicKey: new Uint8Array(ask.keys.owner),
        name: ask.owner.name,
      });
      const next: JoinView = { ...attempt.view };
      delete next.trustOwnerPrompt;
      // Joined: the code has done its job.
      if (next.phase === 'joined') delete next.checkCode;
      attempts.setView(id, attempt, next);
      // Its user acted: it no longer counts, and other cards may join now.
      if (attempt.record) records.decideJoin(attempt.record);
      else reconsider();
    },
  };
}
