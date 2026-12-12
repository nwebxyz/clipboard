import type { Client } from '@connectrpc/connect';
import {
  bytesEqual,
  checkCode,
  commitmentMatches,
  generateOwnerNonce,
} from '@clipboard/crypto';
import {
  Clipboard_State,
  type Member,
  Member_Status,
  type PublicClipboardService,
} from '@clipboard/proto-gen';
import { ownerMayAutoAnswer } from '@clipboard/protocol';
import type { ClipboardsView } from '../clipboards.js';
import type { StreamReady } from '../ready.js';
import type { ClipboardState, MemberView } from '../types.js';
import { ApproveError, isFinal } from './outcomes.js';
import type { OwnerEntryRecord, Records } from './records.js';

/*
 * The owner tab's side of joining (docs/joining.md, "What each tab checks
 * itself"):
 *
 * - It answers each entry once, with 32 fresh random bytes, and keeps the
 *   commitment it answered and the value it sent (OwnerEntryRecord). The check
 *   code comes from those and its own key pair, never from a later snapshot.
 * - It checks each revealed key against the kept commitment. A mismatch shows
 *   `key-mismatch`, is never approved, and is rejected by the tab itself.
 * - It answers by itself only while `ownerMayAutoAnswer` allows, over every
 *   entry it answered in the clipboard. Past that a request shows
 *   `needsClick` and is answered on Show check code.
 * - A member the API shows as joined with a key this tab didn't approve shows
 *   `not-approved` (Task 7 wraps keys only to `approvedKey`).
 */

type ClipboardClient = Client<typeof PublicClipboardService>;

const COMMITMENT_BYTES = 32;

export interface OwnerJoiningDeps {
  client: ClipboardClient;
  ready: StreamReady;
  records: Records;
  view: ClipboardsView;
}

export interface OwnerJoining {
  decorate(s: ClipboardState): ClipboardState;
  onSnapshot(s: ClipboardState): void;
  forget(id: string): void;
  approve(id: string, memberId: string): Promise<void>;
  reject(id: string, memberId: string): Promise<void>;
  showCheckCode(id: string, memberId: string): Promise<void>;
  removeMember(id: string, memberId: string): Promise<void>;
}

/** A revealed key, checked against the kept commitment. */
interface Check {
  key: Uint8Array;
  /** Unset while it's being worked out. */
  result?: { code: string } | 'mismatch';
}

/** What the tab is doing about one clipboard's entries. */
interface Tracking {
  checks: Map<string, Check>;
  /** AnswerJoin calls: a failed one is sent again, with the same nonce. */
  answers: Map<string, 'sending' | 'sent' | 'failed' | 'refused'>;
  /** Entries this tab rejected by itself for a key mismatch. */
  declined: Set<string>;
}

const isWaiting = (m: Member) =>
  m.status === Member_Status.PENDING &&
  m.keyCommitment.length === COMMITMENT_BYTES;

export function createOwnerJoining(deps: OwnerJoiningDeps): OwnerJoining {
  const { client, ready, records, view } = deps;
  const tracking = new Map<string, Tracking>();

  function trackingOf(id: string): Tracking {
    let t = tracking.get(id);
    if (t === undefined) {
      t = { checks: new Map(), answers: new Map(), declined: new Set() };
      tracking.set(id, t);
    }
    return t;
  }

  const answeredIn = (id: string) => [...records.answered(id).values()];
  /**
   * Whether this tab owns the open clipboard: it holds the owner key pair,
   * which only a clipboard it made or adopted has (keyring.ts). Never the
   * snapshot's viewer.
   */
  const owns = (id: string) => view.ownerKeyPairOf(id) !== undefined;

  /** Sends the record's answer. Resolves once the call is done. */
  async function send(id: string, record: OwnerEntryRecord): Promise<void> {
    const { answers } = trackingOf(id);
    answers.set(record.memberId, 'sending');
    try {
      await client.answerJoin({
        clipboardId: id,
        streamId: await ready.streamId(),
        memberId: record.memberId,
        ownerNonce: record.nonce,
      });
      answers.set(record.memberId, 'sent');
    } catch (err) {
      answers.set(record.memberId, isFinal(err) ? 'refused' : 'failed');
      throw err;
    }
  }

  /** Answers an entry: the record first, so it is answered once. */
  function answer(id: string, m: Member): Promise<void> {
    const record: OwnerEntryRecord = {
      memberId: m.id,
      commitment: new Uint8Array(m.keyCommitment),
      nonce: generateOwnerNonce(),
      decidedByUser: false,
      checkedBySignature: false,
    };
    records.addAnswer(id, record);
    return send(id, record);
  }

  /** Works out the check for the key this snapshot shows, once per key. */
  function check(id: string, record: OwnerEntryRecord, key: Uint8Array) {
    const { checks } = trackingOf(id);
    const known = checks.get(record.memberId);
    if (known && bytesEqual(known.key, key)) return;
    const c: Check = { key: new Uint8Array(key) };
    checks.set(record.memberId, c);
    void (async () => {
      const own = view.ownerKeyPairOf(id);
      if (own === undefined) return;
      const matches = await commitmentMatches(record.commitment, id, c.key);
      c.result = matches
        ? {
            code: await checkCode({
              clipboardId: id,
              ownerPublicKey: own.publicKey,
              memberPublicKey: c.key,
              ownerNonce: record.nonce,
            }),
          }
        : 'mismatch';
      view.refresh(id);
      if (c.result === 'mismatch') rejectMismatch(id, record.memberId);
    })().catch(() => undefined);
  }

  /** A key that doesn't match its commitment is never approved: reject it. */
  function rejectMismatch(id: string, memberId: string) {
    const { declined } = trackingOf(id);
    const m = view.find(id)?.clipboard.members.find((x) => x.id === memberId);
    if (m?.status !== Member_Status.PENDING || declined.has(memberId)) return;
    declined.add(memberId);
    void (async () => {
      const streamId = await ready.streamId();
      await client.declineJoin({ clipboardId: id, streamId, memberId });
    })().catch(() => declined.delete(memberId));
  }

  function rowOf(id: string, m: Member): MemberView {
    const row: MemberView = {
      member: m,
      needsClick: false,
      awaitingLetIn: false,
      newDevice: false,
    };
    const record = records.answered(id).get(m.id);
    const c = tracking.get(id)?.checks.get(m.id);
    const result = c && bytesEqual(c.key, m.publicKey) ? c.result : undefined;
    if (m.status === Member_Status.JOINED) {
      const approved = record?.approvedKey;
      if (!approved || !bytesEqual(approved, m.publicKey)) {
        row.warning = 'not-approved';
      }
    } else if (result === 'mismatch') {
      row.warning = 'key-mismatch';
    } else if (isWaiting(m) && record === undefined) {
      row.needsClick = !ownerMayAutoAnswer(answeredIn(id));
    } else if (m.status === Member_Status.PENDING && result) {
      row.checkCode = result.code;
    }
    return row;
  }

  function ownerOf(id: string): ClipboardState {
    const s = view.find(id);
    if (s?.role !== 'owner' || !owns(id)) throw new ApproveError('not-owner');
    return s;
  }

  return {
    decorate(s) {
      const id = s.clipboard.id;
      if (s.role !== 'owner' || !owns(id)) return s;
      return { ...s, members: s.clipboard.members.map((m) => rowOf(id, m)) };
    },

    onSnapshot(s) {
      const id = s.clipboard.id;
      if (s.clipboard.state === Clipboard_State.CLOSED) {
        // Closed for good: keyring.ts never lets it open or be owned again,
        // so nothing answers these entries a second time.
        tracking.delete(id);
        records.forgetAnswers(id);
        return;
      }
      if (s.role !== 'owner' || !owns(id)) return;
      let answered = false;
      for (const m of s.clipboard.members) {
        if (!isWaiting(m)) continue;
        const record = records.answered(id).get(m.id);
        if (record === undefined) {
          if (!ownerMayAutoAnswer(answeredIn(id))) continue;
          answer(id, m).catch(() => undefined);
          answered = true;
          continue;
        }
        const sent = trackingOf(id).answers.get(m.id);
        if (m.ownerNonce.length === 0 && sent === 'failed') {
          send(id, record).catch(() => undefined);
        }
        if (m.publicKey.length > 0) check(id, record, m.publicKey);
      }
      // Rows past the limit now show Show check code.
      if (answered) view.refresh(id);
    },

    forget(id) {
      tracking.delete(id);
      records.forgetAnswers(id);
    },

    async approve(id, memberId) {
      const s = ownerOf(id);
      const record = records.answered(id).get(memberId);
      if (record === undefined) throw new ApproveError('not-answered');
      const m = s.clipboard.members.find((x) => x.id === memberId);
      if (m === undefined || m.publicKey.length === 0) {
        throw new ApproveError('not-revealed');
      }
      // The key is checked now, against what this tab kept, whatever it showed.
      const key = new Uint8Array(m.publicKey);
      if (!(await commitmentMatches(record.commitment, id, key))) {
        throw new ApproveError('key-mismatch');
      }
      record.approvedKey = key;
      record.decidedByUser = true;
      await client.acceptJoin({
        clipboardId: id,
        streamId: await ready.streamId(),
        memberId,
      });
    },

    async reject(id, memberId) {
      ownerOf(id);
      const record = records.answered(id).get(memberId);
      if (record) record.decidedByUser = true;
      await client.declineJoin({
        clipboardId: id,
        streamId: await ready.streamId(),
        memberId,
      });
    },

    async showCheckCode(id, memberId) {
      const s = ownerOf(id);
      const m = s.clipboard.members.find((x) => x.id === memberId);
      if (m === undefined || !isWaiting(m)) {
        throw new Error('Nothing to answer for this request.');
      }
      if (records.answered(id).has(memberId)) return;
      const sent = answer(id, m);
      view.refresh(id);
      await sent;
    },

    async removeMember(id, memberId) {
      ownerOf(id);
      await client.removeMember({
        clipboardId: id,
        streamId: await ready.streamId(),
        memberId,
      });
    },
  };
}
