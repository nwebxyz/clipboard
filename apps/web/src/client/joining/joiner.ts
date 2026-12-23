import { type Client, Code, ConnectError } from '@connectrpc/connect';
import type { Clipboard, PublicClipboardService } from '@clipboard/proto-gen';
import type { ClipboardsView } from '../clipboardsView';
import type { StreamReady } from '../ready';
import type { ClipboardState, JoinView } from '../types';
import { createAccountJoins } from './account';
import { createAttempts } from './attempts';
import { createCodeJoins } from './code';
import { createInvites } from './invites';
import type { Records } from './records';
import type { Account } from './trust';

/*
 * The joining tab's side (docs/joining.md): attempts.ts runs each attempt
 * (commit, answer, reveal, check code); code.ts starts one from a code, link
 * or QR, invites.ts from an invite, and account.ts for one of the account's
 * clipboards. Here they come together, with what the card shows and
 * cancelling.
 */

type ClipboardClient = Client<typeof PublicClipboardService>;

export interface JoinerDeps {
  client: ClipboardClient;
  ready: StreamReady;
  records: Records;
  view: ClipboardsView;
  account: Account;
  /** Whether the page is visible: only then does an invite start by itself. */
  visible(): boolean;
}

export interface Joiner {
  decorate(s: ClipboardState): ClipboardState;
  onSnapshot(s: ClipboardState): void;
  /** An item of the owner's opened here: the owner let this tab in. */
  onItemOpened(id: string): void;
  forget(id: string): void;
  /** A snapshot of a clipboard the tab left: whether it shows again. */
  reopens(c: Clipboard): boolean;
  closedWaiting(s: ClipboardState): void;
  setVisible(visible: boolean): void;
  joinByCode(input: string): Promise<string>;
  cancelJoin(id: string): Promise<void>;
  /** The trusted list, the account's devices or login changed. */
  reconsider(): void;
  acceptInvite(id: string): Promise<void>;
  declineInvite(id: string): Promise<void>;
}

export function createJoiner(deps: JoinerDeps): Joiner {
  const { client, ready, view } = deps;
  const attempts = createAttempts(deps);
  const accounts = createAccountJoins({ ...deps, attempts });
  const codes = createCodeJoins({ client, ready, view, attempts, accounts });
  const invites = createInvites({ ...deps, attempts });

  /**
   * What the card shows of this tab's join, with how it started: a running
   * attempt, else an invite or own-device card not started, else how one
   * ended.
   */
  function joinOf(id: string): JoinView | undefined {
    const attempt = attempts.get(id);
    if (attempt?.record) {
      return { ...attempt.view, how: attempt.kind };
    }
    const invite = invites.viewOf(id);
    if (invite) {
      return { ...invite, how: 'invite' };
    }
    const account = accounts.viewOf(id);
    if (account) {
      return { ...account, how: 'account' };
    }
    return attempt && { ...attempt.view, how: attempt.kind };
  }

  return {
    decorate(s) {
      const join = joinOf(s.clipboard.id);
      return join ? { ...s, join } : s;
    },

    onSnapshot(s) {
      attempts.onSnapshot(s);
      invites.onSnapshot(s);
      accounts.onSnapshot(s);
    },

    onItemOpened: (id) => attempts.letIn(id),

    forget(id) {
      const attempt = attempts.get(id);
      if (attempt) {
        attempts.end(id, attempt);
      }
      attempts.delete(id);
      invites.forget(id);
      accounts.forget(id);
    },

    reopens: (c) => invites.reopens(c),
    closedWaiting: (s) => codes.closedWaiting(s),
    setVisible: (visible) => invites.onVisible(visible),
    joinByCode: (input) => codes.joinByCode(input),
    reconsider: () => accounts.reconsider(),
    acceptInvite: (id) => invites.acceptInvite(id),
    declineInvite: (id) => invites.declineInvite(id),

    async cancelJoin(id) {
      const attempt = attempts.get(id);
      if (attempt === undefined) {
        throw new Error('No join to cancel here.');
      }
      if (attempt.record !== undefined) {
        const c = view.find(id)?.clipboard;
        const m = c && attempts.ownEntry(c, attempt);
        const streamId = await ready.streamId();
        // The requester gives up (CANCELLED); leaving does the same before
        // this tab knows its entry.
        const call = m
          ? client.declineJoin({ clipboardId: id, streamId, memberId: m.id })
          : client.leaveClipboards({ streamId, clipboardIds: [id] });
        try {
          await call;
        } catch (err) {
          // Ended already: nothing left to cancel.
          const { code } = ConnectError.from(err);
          if (code !== Code.FailedPrecondition) {
            throw err;
          }
        }
      }
      view.dismiss(id);
    },
  };
}
