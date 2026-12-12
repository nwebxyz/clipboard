import type { ClipboardKeyPair } from '@clipboard/crypto';
import type { Member_Via } from '@clipboard/proto-gen';
import type { Attempt } from '@clipboard/protocol';

/*
 * What a tab sent and received in each join (docs/joining.md, "What each tab
 * checks itself"). The engine keeps these itself and never rebuilds them from
 * a later snapshot: the API can't be trusted with any of it. Memory only.
 */

/** The owner tab's answer to one member entry. Made once, when it answers. */
export interface OwnerEntryRecord {
  readonly memberId: string;
  /** The commitment it answered, copied from the snapshot it answered. */
  readonly commitment: Uint8Array;
  /**
   * How the entry came in (code, invite, account), as the snapshot it
   * answered showed it. Approve or Let in is chosen by this, never by what a
   * later snapshot shows.
   */
  readonly via: Member_Via;
  /** The 32 random bytes it sent. The check code is made from these. */
  readonly nonce: Uint8Array;
  /**
   * The key its user approved or let in, checked against `commitment`. The
   * only key content keys are ever wrapped to for this entry (items/keys.ts).
   */
  approvedKey?: Uint8Array;
  /**
   * Its user removed it, or a snapshot showed its entry ended. No content key
   * goes to it again, whatever a later snapshot shows (a server can show it
   * JOINED again). `approvedKey` stays, to read what it sent before.
   */
  revoked: boolean;
  /** Its user approved, rejected or let it in. An end the API reports isn't. */
  decidedByUser: boolean;
  /** Checked by a trusted own device's signature instead of the code. */
  checkedBySignature: boolean;
}

/** This tab's attempt at joining a clipboard. */
export interface JoinRecord {
  readonly clipboardId: string;
  /** Fresh for this attempt, made after the owner key arrived. */
  readonly keyPair: ClipboardKeyPair;
  /** The owner key the tab received before it committed. */
  readonly ownerPublicKey: Uint8Array;
  /** The owner's answer, taken from the first snapshot that has one. Set once. */
  nonce?: Uint8Array;
  /** Its user started or acted on it (a code join starts with a click). */
  decidedByUser: boolean;
}

export interface Records {
  /** The entries this tab answered in a clipboard it owns, by member ID. */
  answered(clipboardId: string): ReadonlyMap<string, OwnerEntryRecord>;
  addAnswer(clipboardId: string, record: OwnerEntryRecord): void;
  /** This tab's running attempt at joining `clipboardId`. */
  join(clipboardId: string): JoinRecord | undefined;
  startJoin(record: JoinRecord): void;
  /** Its user acted on the attempt: it stops counting. */
  decideJoin(record: JoinRecord): void;
  /** The attempt ended: its key pair goes, and it keeps counting. */
  endJoin(record: JoinRecord): void;
  /** Every attempt this tab took part in, across all clipboards, ended ones included. */
  joinAttempts(): readonly Attempt[];
  /** The clipboard is gone: what this tab answered in it goes too. */
  forgetAnswers(clipboardId: string): void;
}

export function createRecords(): Records {
  const answered = new Map<string, Map<string, OwnerEntryRecord>>();
  const joins = new Map<string, JoinRecord>();
  // What the joiner limit counts outlives each attempt's key pair.
  const attempts: Attempt[] = [];
  const attemptOf = new WeakMap<JoinRecord, Attempt>();
  const none: ReadonlyMap<string, OwnerEntryRecord> = new Map();

  return {
    answered: (clipboardId) => answered.get(clipboardId) ?? none,

    addAnswer(clipboardId, record) {
      let byMember = answered.get(clipboardId);
      if (byMember === undefined) {
        byMember = new Map();
        answered.set(clipboardId, byMember);
      }
      if (byMember.has(record.memberId)) {
        throw new Error('This entry was answered already.');
      }
      byMember.set(record.memberId, record);
    },

    join: (clipboardId) => joins.get(clipboardId),

    startJoin(record) {
      joins.set(record.clipboardId, record);
      const attempt: Attempt = {
        decidedByUser: record.decidedByUser,
        checkedBySignature: false,
      };
      attempts.push(attempt);
      attemptOf.set(record, attempt);
    },

    decideJoin(record) {
      record.decidedByUser = true;
      const attempt = attemptOf.get(record);
      if (attempt) attempt.decidedByUser = true;
    },

    endJoin(record) {
      if (joins.get(record.clipboardId) === record) {
        joins.delete(record.clipboardId);
      }
    },

    joinAttempts: () => attempts,

    forgetAnswers(clipboardId) {
      answered.delete(clipboardId);
    },
  };
}
