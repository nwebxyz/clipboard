import { create } from '@bufbuild/protobuf';
import type { Client } from '@connectrpc/connect';
import { generateClipboardKeyPair, keyCommitment } from '@clipboard/crypto';
import {
  type Clipboard,
  Clipboard_State,
  ClipboardSchema,
  type PublicClipboardService,
} from '@clipboard/proto-gen';
import { parseCodeInput } from '@clipboard/protocol';
import type { ClipboardsView } from '../clipboardsView';
import type { StreamReady } from '../ready';
import type { ClipboardState } from '../types';
import type { AccountJoins } from './account';
import type { Attempt, Attempts } from './attempts';
import { noticeId } from './notices';
import { joinErrorOf } from './outcomes';
import type { JoinRecord } from './records';

/*
 * Joining with the code, link or QR (docs/joining.md): look the code up, make
 * a fresh key pair after the owner key arrived, and commit to it. A code join
 * starts with a click and is never retried by itself. A code that finds
 * nothing open gets a card of its own (notices.ts), and so does a clipboard
 * that closed while this tab waited for its owner.
 *
 * A clipboard this tab's stream shows as the account's, owned by another of
 * its devices, goes the own-device way instead (account.ts): signed, with
 * the code made with both signing keys. The tab tells it by its stream's
 * view, never by the lookup.
 */

type ClipboardClient = Client<typeof PublicClipboardService>;

const KEY_BYTES = 32;

/** How the join a notice is about started, and whose clipboard it was. */
interface NoticeAbout {
  kind?: Attempt['kind'];
  owner?: Clipboard['owner'];
}

export interface CodeJoinsDeps {
  client: ClipboardClient;
  ready: StreamReady;
  view: ClipboardsView;
  attempts: Attempts;
  accounts: AccountJoins;
}

export function createCodeJoins(deps: CodeJoinsDeps) {
  const { client, ready, view, attempts, accounts } = deps;

  /** A notice: a card of its own, with the error (notices.ts). */
  function showNotice(
    code: string,
    error: 'not-found' | 'closed' | 'not-let-in',
    { kind = 'code', owner }: NoticeAbout = {},
  ): string {
    const id = noticeId(code);
    attempts.set(id, {
      kind,
      commitment: new Uint8Array(),
      view: { phase: 'ended', error },
      reveal: 'idle',
      accepting: false,
    });
    view.show(
      create(ClipboardSchema, {
        id,
        code,
        ...(owner && { owner }),
        ...(error === 'not-found' ? {} : { state: Clipboard_State.CLOSED }),
      }),
    );
    return id;
  }

  /** Whether the tab is in the clipboard already, as its owner or a member. */
  function isIn(id: string): boolean {
    const role = view.find(id)?.role;
    return view.ownerKeyPairOf(id) !== undefined || role === 'member';
  }

  return {
    /** A clipboard that closed while this tab waited for its owner. */
    closedWaiting({ clipboard: { code, owner }, join }: ClipboardState) {
      if (join !== undefined) {
        showNotice(code, 'not-let-in', { kind: join.how, owner });
      }
    },

    async joinByCode(input: string): Promise<string> {
      const code = parseCodeInput(input);
      if (code === null) {
        throw new Error('This is not a clipboard code.');
      }
      let found: Clipboard;
      try {
        found = await client.lookupClipboard({
          code,
          streamId: await ready.streamId(),
        });
      } catch (err) {
        const error = joinErrorOf(err);
        if (error !== 'not-found' && error !== 'closed') {
          throw err;
        }
        return showNotice(code, error);
      }
      const id = found.id;
      if (view.find(noticeId(code))) {
        view.dismiss(noticeId(code));
      }
      if (isIn(id)) {
        return id;
      }
      if (accounts.handles(id)) {
        await accounts.ask(id);
        return id;
      }
      if (found.ownerPublicKey.length !== KEY_BYTES) {
        throw new Error('The clipboard came without a valid owner key.');
      }
      // A fresh key pair, made after the owner key arrived.
      const keyPair = await generateClipboardKeyPair();
      const commitment = await keyCommitment(id, keyPair.publicKey);
      // Joining already, or in it since: nothing to start.
      if (attempts.get(id)?.record || isIn(id)) {
        return id;
      }
      // The card shows who it asks until the stream sends this tab's view.
      // It refuses a clipboard that closed on this tab: closing is final.
      if (!view.show(found)) {
        return view.find(id) ? id : showNotice(code, 'closed');
      }
      const record: JoinRecord = {
        clipboardId: id,
        keyPair,
        ownerPublicKey: new Uint8Array(found.ownerPublicKey),
      };
      const attempt: Attempt = {
        kind: 'code',
        commitment,
        view: { phase: 'committing' },
        reveal: 'idle',
        accepting: false,
      };
      attempts.begin(id, attempt, record);
      view.refresh(id);
      try {
        await attempts.commit(id, attempt, code);
      } catch (err) {
        // Anything the card can't show is the caller's to show.
        view.dismiss(id);
        throw err;
      }
      return id;
    },
  };
}
