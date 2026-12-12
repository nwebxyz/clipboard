import type { Client } from '@connectrpc/connect';
import {
  bytesEqual,
  checkCode,
  commitmentMatches,
  generateOwnerNonce,
} from '@clipboard/crypto';
import {
  type Clipboard,
  type Member,
  Member_Status,
  Member_Via,
  type PublicClipboardService,
} from '@clipboard/proto-gen';
import { ownerMayAutoAnswer } from '@clipboard/protocol';
import type { ClipboardsView } from '../clipboardsView.js';
import type { StreamReady } from '../ready.js';
import { isFinal } from './outcomes.js';
import type { OwnerTrust } from './ownerTrust.js';
import type { OwnerEntryRecord, Records } from './records.js';
import type { Standing } from './trust.js';

/*
 * What the owner tab does by itself (docs/joining.md, "What each tab checks
 * itself"):
 *
 * - It answers each entry once, with 32 fresh random bytes, and keeps the
 *   commitment it answered and the value it sent (OwnerEntryRecord). A failed
 *   send goes again with the same value.
 * - It answers by itself only while `ownerMayAutoAnswer` allows, over every
 *   entry it answered in the clipboard. An own device accepted by its
 *   signature stops counting once accepted (records.ts).
 * - It checks each revealed key against the kept commitment, and works out the
 *   check code from that key, the kept nonce and its own key pair: while the
 *   entry waits, and for an accepted invite until Let in. A key that doesn't
 *   match is turned down by the tab itself; a turn-down that fails goes again
 *   on a later snapshot. An own device's key is then checked by ownerTrust.ts,
 *   which accepts a trusted one by itself.
 *
 * Anything that fails here fails closed (no code, no approval) and is tried
 * again on a later snapshot.
 */

type ClipboardClient = Client<typeof PublicClipboardService>;

const COMMITMENT_BYTES = 32;

/** A revealed key, checked against the kept commitment. */
export interface Check {
  key: Uint8Array;
  /** An own device's: what the check depended on (ownerTrust.ts). */
  stamp?: string;
  /**
   * Unset while it's being worked out. `trust` is an own device's; its `code`
   * is unset while no signing key for it is known, and `signedBy` is the
   * trusted key its signature checked out against.
   */
  result?:
    | { code?: string; trust?: Standing['state']; signedBy?: Uint8Array }
    | 'mismatch';
}

/** What the tab is doing about one clipboard's entries. Memory only. */
export interface Tracking {
  checks: Map<string, Check>;
  /** AnswerJoin calls: a failed one is sent again, with the same nonce. */
  answers: Map<string, 'sending' | 'sent' | 'failed' | 'refused'>;
  /** The tab's own turn-downs on their way or done; a failed one is dropped. */
  declines: Set<string>;
  /**
   * Entries its user or the tab turned down: never approved, whatever a
   * later snapshot shows.
   */
  refused: Set<string>;
  /** Keys whose AcceptJoin is on its way: not approved until it succeeds. */
  approving: Map<string, Uint8Array>;
}

export interface AnswersDeps {
  client: ClipboardClient;
  ready: StreamReady;
  records: Records;
  view: ClipboardsView;
  trust: OwnerTrust;
}

export interface Answers {
  /** The clipboard's tracking, made on first use. */
  trackingOf(id: string): Tracking;
  /** The clipboard's tracking, if any. */
  peek(id: string): Tracking | undefined;
  forget(id: string): void;
  /** Answers an entry now (Show check code). */
  answer(id: string, m: Member): Promise<void>;
  /** Answers, sends again and checks what a snapshot of an owned clipboard shows. */
  onSnapshot(id: string, c: Clipboard): void;
}

/** A waiting entry with a commitment: one the owner tab answers. */
export const isWaiting = (m: Member) =>
  m.status === Member_Status.PENDING &&
  m.keyCommitment.length === COMMITMENT_BYTES;

/**
 * An invite its tab accepted, which the owner tab hasn't let in yet. An
 * invite by what the tab kept when it answered, whatever the snapshot shows.
 */
export const awaitsLetIn = (m: Member, record: OwnerEntryRecord) =>
  record.via === Member_Via.INVITE &&
  m.status === Member_Status.JOINED &&
  record.approvedKey === undefined;

export function createAnswers(deps: AnswersDeps): Answers {
  const { client, ready, records, view, trust } = deps;
  const tracking = new Map<string, Tracking>();

  function trackingOf(id: string): Tracking {
    let t = tracking.get(id);
    if (t === undefined) {
      t = {
        checks: new Map(),
        answers: new Map(),
        declines: new Set(),
        refused: new Set(),
        approving: new Map(),
      };
      tracking.set(id, t);
    }
    return t;
  }

  const answeredIn = (id: string) => [...records.answered(id).values()];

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
      via: m.via,
      deviceId: m.deviceId,
      nonce: generateOwnerNonce(),
      revoked: false,
      decidedByUser: false,
      checkedBySignature: false,
    };
    records.addAnswer(id, record);
    return send(id, record);
  }

  /**
   * A key that doesn't match its commitment is never approved or let in:
   * the tab rejects a waiting entry, and removes an invite accepted already.
   */
  function turnDown(id: string, memberId: string) {
    const t = trackingOf(id);
    const m = view.find(id)?.clipboard.members.find((x) => x.id === memberId);
    const record = records.answered(id).get(memberId);
    if (m === undefined || t.declines.has(memberId)) return;
    const waiting = m.status === Member_Status.PENDING;
    if (!waiting && !(record && awaitsLetIn(m, record))) return;
    t.declines.add(memberId);
    t.refused.add(memberId);
    void (async () => {
      const req = {
        clipboardId: id,
        streamId: await ready.streamId(),
        memberId,
      };
      await (waiting ? client.declineJoin(req) : client.removeMember(req));
    })().catch(() => t.declines.delete(memberId));
  }

  /** What a check found, acted on: a turn-down, or a trusted device let in. */
  function act(id: string, memberId: string, c: Check) {
    if (c.result === 'mismatch') turnDown(id, memberId);
    else if (c.result?.trust === 'trusted' && c.result.signedBy) {
      trust.autoAccept(id, memberId, c.key, c.result.signedBy, trackingOf(id));
    }
  }

  /** Works out the check for the key this snapshot shows, once per key. */
  function check(id: string, record: OwnerEntryRecord, m: Member) {
    const t = trackingOf(id);
    const known = t.checks.get(record.memberId);
    const account = record.via === Member_Via.ACCOUNT;
    const stamp = account ? trust.stamp(record, m) : undefined;
    if (known && bytesEqual(known.key, m.publicKey) && known.stamp === stamp) {
      // A turn-down or an acceptance that failed goes again.
      act(id, record.memberId, known);
      return;
    }
    // Without its own key pair the tab can't check: nothing is kept, so a
    // later snapshot tries again.
    const own = view.ownerKeyPairOf(id);
    if (own === undefined) return;
    const c: Check = { key: new Uint8Array(m.publicKey), stamp };
    t.checks.set(record.memberId, c);
    void (async () => {
      const matches = await commitmentMatches(record.commitment, id, c.key);
      if (!matches) c.result = 'mismatch';
      else if (account) c.result = await trust.check(id, record, m, c.key, own);
      else {
        c.result = {
          code: await checkCode({
            clipboardId: id,
            ownerPublicKey: own.publicKey,
            memberPublicKey: c.key,
            ownerNonce: record.nonce,
          }),
        };
      }
      view.refresh(id);
      if (t.checks.get(record.memberId) === c) act(id, record.memberId, c);
    })().catch(() => {
      // No code and no approval; a later snapshot works it out again.
      if (t.checks.get(record.memberId) === c) t.checks.delete(record.memberId);
    });
  }

  return {
    trackingOf,
    peek: (id) => tracking.get(id),
    forget: (id) => void tracking.delete(id),
    answer,

    onSnapshot(id, c) {
      let answered = false;
      for (const m of c.members) {
        const record = records.answered(id).get(m.id);
        // An accepted invite's key is checked for Let in.
        if (record && awaitsLetIn(m, record) && m.publicKey.length > 0) {
          check(id, record, m);
          continue;
        }
        if (!isWaiting(m)) continue;
        if (record === undefined) {
          // An own device too: the API names the device, so a trusted ID
          // alone gets no more answers than anyone else.
          if (!ownerMayAutoAnswer(answeredIn(id))) continue;
          answer(id, m).catch(() => undefined);
          answered = true;
          continue;
        }
        const sent = trackingOf(id).answers.get(m.id);
        if (m.ownerNonce.length === 0 && sent === 'failed') {
          send(id, record).catch(() => undefined);
        }
        if (m.publicKey.length > 0) check(id, record, m);
      }
      // Rows past the limit now show Show check code.
      if (answered) view.refresh(id);
    },
  };
}
