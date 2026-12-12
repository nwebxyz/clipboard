import { type Client, Code, ConnectError } from '@connectrpc/connect';
import type { PublicClipboardService } from '@clipboard/proto-gen';
import type { ClipboardsView } from '../clipboardsView.js';
import type { StreamReady } from '../ready.js';
import type { ClipboardState } from '../types.js';
import { createAttempts } from './attempts.js';
import { createCodeJoins } from './code.js';
import type { Records } from './records.js';

/*
 * The joining tab's side (docs/joining.md): attempts.ts runs each attempt
 * (commit, answer, reveal, check code); code.ts starts one from a code, link
 * or QR. Here they come together, with what the card shows and cancelling.
 */

type ClipboardClient = Client<typeof PublicClipboardService>;

export interface JoinerDeps {
  client: ClipboardClient;
  ready: StreamReady;
  records: Records;
  view: ClipboardsView;
}

export interface Joiner {
  decorate(s: ClipboardState): ClipboardState;
  onSnapshot(s: ClipboardState): void;
  forget(id: string): void;
  joinByCode(input: string): Promise<string>;
  cancelJoin(id: string): Promise<void>;
  showCheckCode(id: string): Promise<void>;
}

export function createJoiner(deps: JoinerDeps): Joiner {
  const { client, ready, records, view } = deps;
  const attempts = createAttempts(deps);
  const codes = createCodeJoins({ client, ready, view, attempts });

  return {
    decorate(s) {
      const attempt = attempts.get(s.clipboard.id);
      return attempt ? { ...s, join: attempt.view } : s;
    },

    onSnapshot: (s) => attempts.onSnapshot(s),

    forget(id) {
      const attempt = attempts.get(id);
      if (attempt) attempts.end(id, attempt);
      attempts.delete(id);
    },

    joinByCode: (input) => codes.joinByCode(input),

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

    showCheckCode() {
      // Joins that wait for a click are invites and new devices (Task 6).
      return Promise.reject(new Error('No join here waits for a click.'));
    },
  };
}
