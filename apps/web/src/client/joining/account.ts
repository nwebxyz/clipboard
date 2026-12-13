import { verifyOwnerKey } from '@clipboard/crypto';
import { type Clipboard, MemberState } from '@clipboard/proto-gen';
import type { ClipboardsView } from '../clipboardsView.js';
import type { ClipboardState, JoinView } from '../types.js';
import {
  eligible as isEligible,
  type How,
  prepare,
  type StartDeps,
} from './accountStart.js';
import type { Attempt, Attempts } from './attempts.js';
import type { Records } from './records.js';
import { type Account, standingOf } from './trust.js';

/*
 * An own device joining the account's clipboards by itself (docs/joining.md,
 * "My devices"). Each clipboard of the account that another device owns shows
 * here with viewer NONE, and the tab decides, from its own trusted list:
 *
 * - The owner device is trusted, and its signature on the clipboard key checks
 *   out against the trusted key (never one the API lists): it joins with no
 *   click.
 * - The trusted list has another key for that device ID, or the signature
 *   doesn't check out: the card shows the `key-changed` warning, and nothing
 *   starts by itself (docs/transfer-protocol.md, "A changed key").
 * - Not trusted: it requests by itself. The code covers both long-term
 *   signing keys: the owner's as the account's device list has it, and its
 *   own. Trust <owner device> trusts that kept key, only on its user's press,
 *   and leaves the code shown.
 * - One clipboard ID per owner key: a key held or joined under another ID
 *   (a replay; the owner's signature doesn't cover the ID) doesn't join by
 *   itself.
 *
 * Whichever way it starts, it signs its key at the reveal and shows the code
 * for as long as the clipboard is open (attempts.ts).
 *
 * The owner inactive, the card waits ("Open clipboard.now on <device>") and
 * tries again once it's active. Any other ending (rejected, removed, another
 * tab, a request that failed) never starts again by itself.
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
  onSnapshot(s: ClipboardState): void;
  /** Decides every card again: the trusted list or the device list changed. */
  reconsider(): void;
  forget(id: string): void;
  /** Trust <owner device>: trusts the owner key the code was made with. */
  trustOwner(id: string): Promise<void>;
}

export function createAccountJoins(deps: AccountJoinsDeps): AccountJoins {
  const { records, view, attempts, account } = deps;
  /** Cards of the account's clipboards this tab saw. */
  const seen = new Set<string>();
  /** What a card shows before an attempt: waiting, or a warning. */
  const before = new Map<string, JoinView>();
  /** One decision per card at a time; one asked for meanwhile runs after. */
  const running = new Map<string, Promise<void>>();
  const again = new Set<string>();

  const eligible = (s: ClipboardState | undefined) => isEligible(account, s);
  const starting: StartDeps = {
    view,
    attempts,
    account,
    beginning: (id) => before.delete(id),
  };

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

  async function start(id: string, c: Clipboard, how: How) {
    const attempt = await prepare(starting, id, c, how);
    // Changed meanwhile: decided again from what it shows now.
    if (attempt === undefined) return void again.add(id);
    view.refresh(id);
    try {
      await attempts.commit(id, attempt);
    } catch (err) {
      // Not a refusal the card shows: it ended, and stays so.
      attempts.setView(id, attempt, { phase: 'ended' });
      throw err;
    }
  }

  async function decide(id: string): Promise<void> {
    const s = view.find(id);
    if (!eligible(s)) return show(id, undefined);
    const c = s.clipboard;
    const attempt = attempts.get(id);
    if (attempt?.record) return;
    if (attempt && !restarts(attempt)) return;
    if (c.ownerState !== MemberState.ACTIVE) {
      return show(id, { phase: 'ended', error: 'owner-inactive' });
    }
    // An owner key held or joined under another ID: the owner's signature
    // doesn't cover the ID, so it may be replayed. Not by itself. Held from
    // here, before any wait, so replays that come together can't all pass;
    // a join it starts keeps it held.
    const release = records.claimOwnerKey(id, c.ownerPublicKey);
    if (release === undefined) return show(id, undefined);
    try {
      await decideHeld(id, c);
    } finally {
      release();
    }
  }

  async function decideHeld(id: string, c: Clipboard) {
    const ownerId = c.owner?.deviceId ?? '';
    const standing = standingOf(account, ownerId);
    if (standing.state === 'trusted') {
      const signed = await verifyOwnerKey(
        standing.key,
        c.ownerKeySignature ?? new Uint8Array(),
        ownerId,
        c.ownerPublicKey,
      );
      if (signed) return start(id, c, { signed: true, ownerKey: standing.key });
    }
    // Another key, or a signature that didn't check out: not by itself.
    if (standing.state !== 'new') {
      return show(id, { phase: 'ended', warning: 'key-changed' });
    }
    // Not listed yet: decided again when "My devices" comes.
    if (standing.key === undefined) return;
    await start(id, c, { signed: false, ownerKey: standing.key });
  }

  function reconsider() {
    for (const id of seen) consider(id);
  }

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
    void track(id, decide(id));
  }

  return {
    viewOf: (id) => before.get(id),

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
      attempts.setView(id, attempt, next);
    },
  };
}
