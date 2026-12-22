import type { Client } from '@connectrpc/connect';
import { bytesEqual, checkCode } from '@clipboard/crypto';
import {
  type Clipboard,
  Clipboard_KeyAlgorithm,
  Clipboard_State,
  Clipboard_Viewer,
  type Member,
  Member_Status,
  type PublicClipboardService,
} from '@clipboard/proto-gen';
import type { ClipboardsView } from '../clipboardsView';
import type { StreamReady } from '../ready';
import type { ClipboardState, JoinProgress } from '../types';
import { ENDINGS, isFinal, joinErrorOf } from './outcomes';
import type { JoinRecord, Records } from './records';
import type { Account } from './trust';

/*
 * The joining tab's attempts, one per card, however they started (a code, an
 * invite, an own device): commit to a fresh key, keep the first answer,
 * reveal, and show the check code (docs/joining.md, "What each tab checks
 * itself"). The owner key, the answer and an own device's signing keys kept in
 * the JoinRecord never change during the attempt; the code comes from them.
 *
 * The code shows while the join waits. A code join's goes once joined; an
 * invite keeps it until an item of the owner's opens (the owner still has to
 * let it in, and wraps no key to it before that). An own device signs the
 * key it reveals, and its code covers both long-term signing keys. It shows
 * the code for as long as the clipboard is open, once joined too, as the
 * owner device does (docs/joining.md, "My devices").
 *
 * A JOINED is believed only once this tab could have reached it: after its
 * reveal went out and, for an invite, after its own user accepted. Before
 * that it's ignored.
 */

type ClipboardClient = Client<typeof PublicClipboardService>;

const NONCE_BYTES = 32;

/** One card's join, as this tab runs it. */
export interface Attempt {
  kind: 'code' | 'invite' | 'account';
  /** An invite's entry, known from the invite on. */
  memberId?: string;
  /** Set while the attempt runs. */
  record?: JoinRecord;
  /** The commitment it sent: its entry is the one with it. */
  commitment: Uint8Array;
  view: JoinProgress;
  reveal: 'idle' | 'sending' | 'sent' | 'failed' | 'refused';
  /** An invite its user accepted: AcceptJoin is on its way or went through. */
  accepting: boolean;
}

export interface AttemptsDeps {
  client: ClipboardClient;
  ready: StreamReady;
  records: Records;
  view: ClipboardsView;
  account: Account;
}

export interface Attempts {
  get(id: string): Attempt | undefined;
  set(id: string, attempt: Attempt): void;
  delete(id: string): void;
  /** Shows the attempt's new view, if it's still the card's. */
  setView(id: string, attempt: Attempt, next: JoinProgress): void;
  /** Starts an attempt: its key pair is kept. */
  begin(id: string, attempt: Attempt, record: JoinRecord): void;
  /**
   * Sends the commitment (RequestJoin). A refusal the card can show ends the
   * attempt and shows it (false). Any other failure ends it, shows `failed`,
   * leaves the clipboard in case the entry was made anyway (a lost
   * response), and rethrows. Either way a warning on the card stays.
   */
  commit(id: string, attempt: Attempt, code?: string): Promise<boolean>;
  /** The attempt is over: its key pair goes. */
  end(id: string, attempt: Attempt): void;
  /** This tab's entry in a snapshot: the one with its commitment. */
  ownEntry(c: Clipboard, attempt: Attempt): Member | undefined;
  /** The owner let this tab in: an accepted invite's check code goes. */
  letIn(id: string): void;
  /** Moves running attempts on with each snapshot. */
  onSnapshot(s: ClipboardState): void;
}

export function createAttempts(deps: AttemptsDeps): Attempts {
  const { client, ready, records, view, account } = deps;
  const attempts = new Map<string, Attempt>();

  function setView(id: string, attempt: Attempt, next: JoinProgress) {
    attempt.view = next;
    if (attempts.get(id) === attempt) {
      view.refresh(id);
    }
  }

  function end(id: string, attempt: Attempt) {
    if (attempt.record === undefined) {
      return;
    }
    records.endJoin(attempt.record);
    attempt.record = undefined;
    view.dropMemberKeyPair(id);
  }

  const ownEntry = (c: Clipboard, attempt: Attempt) =>
    c.members.find((m) => bytesEqual(m.keyCommitment, attempt.commitment));

  /** Joined: a code join's check code goes. */
  function joined(attempt: Attempt, v: JoinProgress): JoinProgress {
    const next: JoinProgress = { ...v, phase: 'joined' };
    if (attempt.kind === 'code') {
      delete next.checkCode;
    }
    return next;
  }

  /** Reveals the key once the answer is in, and works out the code. */
  function reveal(id: string, attempt: Attempt, record: JoinRecord, m: Member) {
    const nonce = record.nonce;
    if (nonce === undefined) {
      return;
    }
    attempt.reveal = 'sending';
    const { publicKey } = record.keyPair;
    const signingKeys = record.signingKeys;
    void (async () => {
      try {
        // An own device signs its key with its long-term key.
        const keySignature =
          signingKeys && (await account.signMemberKey(id, publicKey));
        const [code] = await Promise.all([
          checkCode({
            clipboardId: id,
            ownerPublicKey: record.ownerPublicKey,
            memberPublicKey: publicKey,
            ownerNonce: nonce,
            ...(signingKeys && { signingKeys }),
          }),
          (async () =>
            client.revealJoin({
              clipboardId: id,
              streamId: await ready.streamId(),
              memberId: m.id,
              publicKey,
              ...(keySignature && { keySignature }),
            }))(),
        ]);
        attempt.reveal = 'sent';
        const next: JoinProgress = { ...attempt.view, checkCode: code };
        setView(
          id,
          attempt,
          next.phase === 'joined'
            ? joined(attempt, next)
            : { ...next, phase: 'revealed' },
        );
      } catch (err) {
        attempt.reveal = isFinal(err) ? 'refused' : 'failed';
      }
    })();
  }

  /** Whether this tab could have joined yet: revealed, and accepted if invited. */
  function mayBeJoined(attempt: Attempt, record: JoinRecord): boolean {
    const revealed =
      record.nonce !== undefined &&
      attempt.reveal !== 'idle' &&
      attempt.reveal !== 'refused';
    return revealed && (attempt.kind !== 'invite' || attempt.accepting);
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
      if (record.nonce !== undefined && again) {
        reveal(id, attempt, record, m);
      }
      return;
    }
    if (m.status === Member_Status.JOINED) {
      // A JOINED this tab couldn't have reached yet isn't believed.
      if (!mayBeJoined(attempt, record)) {
        return;
      }
      if (attempt.view.phase !== 'joined') {
        setView(id, attempt, joined(attempt, attempt.view));
      }
      return;
    }
    // Ended: rejected, declined, cancelled, left or removed.
    end(id, attempt);
    const next: JoinProgress = { ...attempt.view, phase: 'ended' };
    const error = ENDINGS[m.status];
    if (error) {
      next.error = error;
    }
    setView(id, attempt, next);
  }

  return {
    get: (id) => attempts.get(id),
    set: (id, attempt) => void attempts.set(id, attempt),
    delete: (id) => void attempts.delete(id),
    setView,
    end,
    ownEntry,

    begin(id, attempt, record) {
      attempt.record = record;
      records.startJoin(record);
      attempts.set(id, attempt);
      view.setMemberKeyPair(id, record.keyPair);
    },

    letIn(id) {
      const attempt = attempts.get(id);
      if (
        attempt?.kind !== 'invite' ||
        attempt.view.phase !== 'joined' ||
        attempt.view.checkCode === undefined
      ) {
        return;
      }
      const next = { ...attempt.view };
      delete next.checkCode;
      setView(id, attempt, next);
    },

    async commit(id, attempt, code) {
      try {
        await client.requestJoin({
          clipboardId: id,
          streamId: await ready.streamId(),
          keyCommitment: attempt.commitment,
          keyAlgorithm: Clipboard_KeyAlgorithm.X25519,
          ...(code === undefined ? {} : { code }),
        });
      } catch (err) {
        end(id, attempt);
        const error = joinErrorOf(err);
        const { warning } = attempt.view;
        setView(id, attempt, {
          phase: 'ended',
          error: error ?? 'failed',
          ...(warning && { warning }),
        });
        if (error !== undefined) {
          return false;
        }
        // The entry may exist anyway (a lost response): leaving cancels it.
        void ready
          .streamId()
          .then((streamId) =>
            client.leaveClipboards({ streamId, clipboardIds: [id] }),
          )
          .catch(() => undefined);
        throw err;
      }
      if (attempt.view.phase === 'committing') {
        setView(id, attempt, { ...attempt.view, phase: 'waiting-answer' });
      }
      return true;
    },

    onSnapshot(s) {
      const id = s.clipboard.id;
      const attempt = attempts.get(id);
      const record = attempt?.record;
      if (attempt === undefined || record === undefined) {
        return;
      }
      // Its keys went with it, and the clipboard goes from the state.
      if (s.clipboard.state === Clipboard_State.CLOSED) {
        return end(id, attempt);
      }
      if (s.clipboard.viewer !== Clipboard_Viewer.MEMBER) {
        return;
      }
      const m = ownEntry(s.clipboard, attempt);
      if (m) {
        onEntry(id, attempt, record, m);
      }
    },
  };
}
