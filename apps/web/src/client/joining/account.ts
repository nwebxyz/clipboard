import { verifyOwnerKey } from '@clipboard/crypto';
import { type Clipboard, MemberState } from '@clipboard/proto-gen';
import type { ClipboardsView } from '../clipboardsView';
import type { ClipboardState, JoinProgress } from '../types';
import {
  eligible as isEligible,
  type How,
  prepare,
  type StartDeps,
} from './accountStart';
import type { Attempt, Attempts } from './attempts';
import { JoinError } from './outcomes';
import { type Account, type Standing, standingOf } from './trust';

/*
 * An own device joining the account's clipboards (docs/joining.md, "My
 * devices"). Each clipboard of the account that another device owns shows
 * here with viewer NONE. The joining side trusts the API: it joins every one
 * by itself, whether or not it trusts the owner device, and never adds the
 * owner device to its trusted list. Its one check:
 *
 * - The owner device is on its trusted list, and either its signature on the
 *   clipboard key doesn't check out against the trusted key, or the device
 *   list shows another key for it: the card shows the `key-changed` warning,
 *   and nothing starts by itself (docs/transfer-protocol.md, "A changed
 *   key").
 *
 * It signs its key at the reveal, and the code covers both long-term signing
 * keys: its own, and the owner's as the trusted list (else the account's
 * device list) has it. It shows the code for as long as the clipboard is open
 * (attempts.ts).
 *
 * Its user typing the code, or opening the link or QR, of such a clipboard
 * starts it the same way at once (`ask`), the warning shown if there is one.
 *
 * The owner inactive, the card waits ("Open clipboard.now on <device>") and
 * tries again once it's active. Any other ending (rejected, removed, another
 * tab, a request that failed) never starts again by itself.
 */

export interface AccountJoinsDeps {
  view: ClipboardsView;
  attempts: Attempts;
  account: Account;
}

export interface AccountJoins {
  /** What a card shows before its attempt starts, if anything. */
  viewOf(id: string): JoinProgress | undefined;
  onSnapshot(s: ClipboardState): void;
  /** Decides every card again: the trusted list or the device list changed. */
  reconsider(): void;
  forget(id: string): void;
  /** Whether a code join of this clipboard goes the own-device way. */
  handles(id: string): boolean;
  /** Its user asked with the code, link or QR: starts at once, unless running. */
  ask(id: string): Promise<void>;
}

export function createAccountJoins(deps: AccountJoinsDeps): AccountJoins {
  const { view, attempts, account } = deps;
  /** Cards of the account's clipboards this tab saw. */
  const seen = new Set<string>();
  /** What a card shows before an attempt: waiting, or a warning. */
  const before = new Map<string, JoinProgress>();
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

  function show(id: string, next: JoinProgress | undefined) {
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
    if (attempt === undefined) {
      return void again.add(id);
    }
    view.refresh(id);
    // A failure shows on the card, and it stays so.
    await attempts.commit(id, attempt);
  }

  async function decide(id: string): Promise<void> {
    const s = view.find(id);
    if (!eligible(s)) {
      return show(id, undefined);
    }
    const c = s.clipboard;
    const attempt = attempts.get(id);
    if (attempt?.record) {
      return;
    }
    if (attempt && !restarts(attempt)) {
      return;
    }
    if (c.ownerState !== MemberState.ACTIVE) {
      return show(id, { phase: 'ended', error: 'owner-inactive' });
    }
    const { changed, key } = await ownerStanding(c);
    if (changed) {
      return show(id, { phase: 'ended', warning: 'key-changed' });
    }
    // Not listed yet: decided again when "My devices" comes.
    if (key === undefined) {
      return;
    }
    await start(id, c, { ownerKey: key });
  }

  /**
   * The owner device's signing key for the code, and whether it changed: the
   * device is trusted, and its key is listed otherwise or its signature on
   * the clipboard key doesn't check out against the trusted key.
   */
  async function ownerStanding(
    c: Clipboard,
  ): Promise<{ changed: boolean; key: Standing['key'] }> {
    const ownerId = c.owner?.deviceId ?? '';
    const standing = standingOf(account, ownerId);
    if (standing.state !== 'trusted') {
      return { changed: standing.state === 'key-changed', key: standing.key };
    }
    const signed = await verifyOwnerKey(
      standing.key,
      c.ownerKeySignature ?? new Uint8Array(),
      ownerId,
      c.ownerPublicKey,
    );
    return { changed: !signed, key: standing.key };
  }

  /** Its user's code join: a warning doesn't stop it, it stays shown. */
  async function asked(id: string): Promise<void> {
    const s = view.find(id);
    if (!eligible(s) || attempts.get(id)?.record) {
      return;
    }
    const c = s.clipboard;
    const { changed, key } = await ownerStanding(c);
    if (key === undefined) {
      throw new JoinError('owner-not-listed');
    }
    await start(id, c, { ownerKey: key, changed });
  }

  function reconsider() {
    for (const id of seen) {
      consider(id);
    }
  }

  /** Runs a decision; one asked for meanwhile runs after it. */
  function track(id: string, run: Promise<void>): Promise<void> {
    const done: Promise<void> = run
      .catch(() => undefined)
      .finally(() => {
        if (running.get(id) === done) {
          running.delete(id);
        }
        if (again.delete(id)) {
          consider(id);
        }
      });
    running.set(id, done);
    return run;
  }

  function consider(id: string) {
    if (running.has(id)) {
      return void again.add(id);
    }
    void track(id, decide(id));
  }

  return {
    viewOf: (id) => before.get(id),

    onSnapshot(s) {
      const id = s.clipboard.id;
      if (!eligible(s) && !seen.has(id)) {
        return;
      }
      seen.add(id);
      consider(id);
    },

    reconsider,

    forget(id) {
      seen.delete(id);
      before.delete(id);
    },

    handles: (id) => eligible(view.find(id)),

    async ask(id) {
      // A decision on its way finishes first: it may have started one.
      await running.get(id);
      await track(id, asked(id));
    },
  };
}
