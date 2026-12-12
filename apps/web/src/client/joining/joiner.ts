import { type Client, Code, ConnectError } from '@connectrpc/connect';
import type { Clipboard, PublicClipboardService } from '@clipboard/proto-gen';
import type { ClipboardsView } from '../clipboardsView.js';
import type { StreamReady } from '../ready.js';
import type { ClipboardState } from '../types.js';
import { createAccountJoins } from './account.js';
import { createAttempts } from './attempts.js';
import { createCodeJoins } from './code.js';
import { createInvites } from './invites.js';
import type { Records } from './records.js';
import type { Account } from './trust.js';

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
  forget(id: string): void;
  /** A snapshot of a clipboard the tab left: whether it shows again. */
  reopens(c: Clipboard): boolean;
  setVisible(visible: boolean): void;
  joinByCode(input: string): Promise<string>;
  cancelJoin(id: string): Promise<void>;
  showCheckCode(id: string): Promise<void>;
  /** Trust <owner device> on an own device's card. */
  trustOwner(id: string): Promise<void>;
  /** The trusted list, the account's devices or login changed. */
  reconsider(): void;
  acceptInvite(id: string): Promise<void>;
  declineInvite(id: string): Promise<void>;
}

export function createJoiner(deps: JoinerDeps): Joiner {
  const { client, ready, records, view } = deps;
  const attempts = createAttempts(deps);
  const codes = createCodeJoins({ client, ready, view, attempts });
  const invites = createInvites({ ...deps, attempts });
  const accounts = createAccountJoins({ ...deps, attempts });

  return {
    decorate(s) {
      const id = s.clipboard.id;
      const attempt = attempts.get(id);
      // A running attempt, else an invite or own-device card not started,
      // else how one ended.
      const join =
        (attempt?.record && attempt.view) ??
        invites.viewOf(id) ??
        accounts.viewOf(id) ??
        attempt?.view;
      return join ? { ...s, join } : s;
    },

    onSnapshot(s) {
      attempts.onSnapshot(s);
      invites.onSnapshot(s);
      accounts.onSnapshot(s);
    },

    forget(id) {
      const attempt = attempts.get(id);
      if (attempt) attempts.end(id, attempt);
      attempts.delete(id);
      invites.forget(id);
      accounts.forget(id);
    },

    reopens: (c) => invites.reopens(c),
    setVisible: (visible) => invites.onVisible(visible),
    joinByCode: (input) => codes.joinByCode(input),
    // An invite's card is the invite's, whoever owns the clipboard.
    showCheckCode: (id) =>
      invites.viewOf(id) === undefined && accounts.handles(id)
        ? accounts.showCheckCode(id)
        : invites.showCheckCode(id),
    trustOwner: (id) => accounts.trustOwner(id),
    reconsider: () => accounts.reconsider(),
    acceptInvite: (id) => invites.acceptInvite(id),
    declineInvite: (id) => invites.declineInvite(id),

    async cancelJoin(id) {
      const attempt = attempts.get(id);
      if (attempt === undefined) throw new Error('No join to cancel here.');
      const record = attempt.record;
      if (record !== undefined) {
        records.decideJoin(record);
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
          if (code !== Code.FailedPrecondition) throw err;
        }
      }
      view.dismiss(id);
    },
  };
}
