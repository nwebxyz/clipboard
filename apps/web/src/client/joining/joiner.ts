import { create } from '@bufbuild/protobuf';
import { type Client, Code, ConnectError } from '@connectrpc/connect';
import {
  bytesEqual,
  checkCode,
  generateClipboardKeyPair,
  keyCommitment,
} from '@clipboard/crypto';
import {
  type Clipboard,
  Clipboard_KeyAlgorithm,
  Clipboard_State,
  Clipboard_Viewer,
  ClipboardSchema,
  type Member,
  Member_Status,
  type PublicClipboardService,
} from '@clipboard/proto-gen';
import { parseCodeInput } from '@clipboard/protocol';
import type { ClipboardsView } from '../clipboards.js';
import type { StreamReady } from '../ready.js';
import type { ClipboardState, JoinView } from '../types.js';
import { ENDINGS, isFinal, joinErrorOf } from './outcomes.js';
import type { JoinRecord, Records } from './records.js';

/*
 * The joining tab's side (docs/joining.md, "Joining with the code, link or
 * QR" and "What each tab checks itself"): look the code up, make a fresh key
 * pair, commit to it, reveal it once the owner's answer arrives, and show the
 * check code. The owner key it looked up and the first answer it received are
 * kept in the JoinRecord and never change during the attempt; the code comes
 * from them. A code join starts with a click and is never retried by itself.
 */

type ClipboardClient = Client<typeof PublicClipboardService>;

const KEY_BYTES = 32;
const NONCE_BYTES = 32;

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

/** One card's join, as this tab runs it. */
interface Attempt {
  /** Set while the attempt runs. */
  record?: JoinRecord;
  commitment: Uint8Array;
  view: JoinView;
  reveal: 'idle' | 'sending' | 'sent' | 'failed' | 'refused';
}

/** The card for a code that found nothing open. */
const failedCardId = (code: string) => `code:${code}`;

export function createJoiner(deps: JoinerDeps): Joiner {
  const { client, ready, records, view } = deps;
  const attempts = new Map<string, Attempt>();

  function setView(id: string, attempt: Attempt, next: JoinView) {
    attempt.view = next;
    if (attempts.get(id) === attempt) view.refresh(id);
  }

  /** The attempt is over: its key pair goes; it still counts as one. */
  function end(id: string, attempt: Attempt) {
    if (attempt.record === undefined) return;
    records.endJoin(attempt.record);
    attempt.record = undefined;
    view.dropMemberKeyPair(id);
  }

  /** This tab's entry in a snapshot: the one with its commitment. */
  const ownEntry = (c: Clipboard, attempt: Attempt) =>
    c.members.find((m) => bytesEqual(m.keyCommitment, attempt.commitment));

  /** Reveals the key once the answer is in, and works out the code. */
  function reveal(id: string, attempt: Attempt, record: JoinRecord, m: Member) {
    const nonce = record.nonce;
    if (nonce === undefined) return;
    attempt.reveal = 'sending';
    void (async () => {
      try {
        const [code] = await Promise.all([
          checkCode({
            clipboardId: id,
            ownerPublicKey: record.ownerPublicKey,
            memberPublicKey: record.keyPair.publicKey,
            ownerNonce: nonce,
          }),
          (async () =>
            client.revealJoin({
              clipboardId: id,
              streamId: await ready.streamId(),
              memberId: m.id,
              publicKey: record.keyPair.publicKey,
            }))(),
        ]);
        attempt.reveal = 'sent';
        const waiting = attempt.view.phase !== 'joined';
        setView(id, attempt, {
          ...attempt.view,
          phase: waiting ? 'revealed' : 'joined',
          checkCode: code,
        });
      } catch (err) {
        attempt.reveal = isFinal(err) ? 'refused' : 'failed';
      }
    })();
  }

  function onEntry(
    id: string,
    attempt: Attempt,
    record: JoinRecord,
    m: Member,
  ) {
    if (m.status === Member_Status.PENDING) {
      // The first answer is the one: it never changes during the attempt.
      if (record.nonce === undefined && m.ownerNonce.length === NONCE_BYTES) {
        record.nonce = new Uint8Array(m.ownerNonce);
      }
      const again = attempt.reveal === 'idle' || attempt.reveal === 'failed';
      if (record.nonce !== undefined && again) reveal(id, attempt, record, m);
      return;
    }
    if (m.status === Member_Status.JOINED) {
      if (attempt.view.phase !== 'joined') {
        setView(id, attempt, { ...attempt.view, phase: 'joined' });
      }
      return;
    }
    // Ended: rejected, declined, cancelled, left or removed.
    end(id, attempt);
    const next: JoinView = { ...attempt.view, phase: 'ended' };
    const error = ENDINGS[m.status];
    if (error) next.error = error;
    setView(id, attempt, next);
  }

  /** A code that found nothing open: a card of its own, with the error. */
  function showFailure(code: string, error: 'not-found' | 'closed'): string {
    const id = failedCardId(code);
    attempts.set(id, {
      commitment: new Uint8Array(),
      view: { phase: 'ended', error },
      reveal: 'idle',
    });
    view.show(
      create(ClipboardSchema, {
        id,
        code,
        ...(error === 'closed' ? { state: Clipboard_State.CLOSED } : {}),
      }),
    );
    return id;
  }

  return {
    decorate(s) {
      const attempt = attempts.get(s.clipboard.id);
      return attempt ? { ...s, join: attempt.view } : s;
    },

    onSnapshot(s) {
      const id = s.clipboard.id;
      const attempt = attempts.get(id);
      const record = attempt?.record;
      if (attempt === undefined || record === undefined) return;
      // Its keys went with it; the card shows it closed.
      if (s.clipboard.state === Clipboard_State.CLOSED) return end(id, attempt);
      if (s.clipboard.viewer !== Clipboard_Viewer.MEMBER) return;
      const m = ownEntry(s.clipboard, attempt);
      if (m) onEntry(id, attempt, record, m);
    },

    forget(id) {
      const attempt = attempts.get(id);
      if (attempt) end(id, attempt);
      attempts.delete(id);
    },

    async joinByCode(input) {
      const code = parseCodeInput(input);
      if (code === null) throw new Error('This is not a clipboard code.');
      let found: Clipboard;
      try {
        found = await client.lookupClipboard({
          code,
          streamId: await ready.streamId(),
        });
      } catch (err) {
        const error = joinErrorOf(err);
        if (error !== 'not-found' && error !== 'closed') throw err;
        return showFailure(code, error);
      }
      const id = found.id;
      if (view.find(failedCardId(code))) view.dismiss(failedCardId(code));
      const role = view.find(id)?.role;
      if (role === 'owner' || role === 'member') return id;
      if (found.ownerPublicKey.length !== KEY_BYTES) {
        throw new Error('The clipboard came without a valid owner key.');
      }
      // A fresh key pair, made after the owner key arrived.
      const keyPair = await generateClipboardKeyPair();
      const commitment = await keyCommitment(id, keyPair.publicKey);
      if (attempts.get(id)?.record) return id; // Joining already.
      const record: JoinRecord = {
        clipboardId: id,
        keyPair,
        ownerPublicKey: new Uint8Array(found.ownerPublicKey),
        // A code join starts with the user's click: it's theirs, not one the
        // API could start, so it doesn't count toward the joiner limit.
        decidedByUser: true,
      };
      const attempt: Attempt = {
        record,
        commitment,
        view: { phase: 'committing' },
        reveal: 'idle',
      };
      records.startJoin(record);
      attempts.set(id, attempt);
      view.setMemberKeyPair(id, keyPair);
      // The card shows who it asks until the stream sends this tab's view.
      view.show(found);
      if (view.find(id) === undefined) {
        // It closed on this tab already: closing is final.
        end(id, attempt);
        attempts.delete(id);
        return showFailure(code, 'closed');
      }
      try {
        await client.requestJoin({
          clipboardId: id,
          streamId: await ready.streamId(),
          keyCommitment: commitment,
          keyAlgorithm: Clipboard_KeyAlgorithm.X25519,
          code,
        });
      } catch (err) {
        end(id, attempt);
        const error = joinErrorOf(err);
        if (error !== undefined) {
          setView(id, attempt, { phase: 'ended', error });
          return id;
        }
        // Anything else is the caller's to show. The entry may exist anyway
        // (a lost response): leaving cancels it.
        view.dismiss(id);
        void ready
          .streamId()
          .then((streamId) =>
            client.leaveClipboards({ streamId, clipboardIds: [id] }),
          )
          .catch(() => undefined);
        throw err;
      }
      if (attempt.view.phase === 'committing') {
        setView(id, attempt, { phase: 'waiting-answer' });
      }
      return id;
    },

    async cancelJoin(id) {
      const attempt = attempts.get(id);
      if (attempt === undefined) throw new Error('No join to cancel here.');
      const record = attempt.record;
      if (record !== undefined) {
        records.decideJoin(record);
        const c = view.find(id)?.clipboard;
        const m = c && ownEntry(c, attempt);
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
