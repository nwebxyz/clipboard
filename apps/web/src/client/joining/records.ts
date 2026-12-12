import { type ClipboardKeyPair, toBase64Url } from '@clipboard/crypto';
import type { Member_Via } from '@clipboard/proto-gen';
import type { Attempt } from '@clipboard/protocol';

/*
 * What a tab sent and received in each join (docs/joining.md, "What each tab
 * checks itself"). The engine keeps these itself and never rebuilds them from
 * a later snapshot: the API can't be trusted with any of it. Memory only.
 */

/**
 * The two long-term signing keys an own-device check code was made with
 * (docs/joining.md, "The signatures"): this device's own, and the other
 * device's as the account's device list or the trusted list gave it. Kept
 * once set: a later device list never changes them.
 */
export interface SigningKeys {
  readonly owner: Uint8Array;
  readonly member: Uint8Array;
}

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
  /**
   * The device the entry named when the tab answered. An own device is
   * checked and trusted under this ID only: an entry that later names
   * another device is never accepted or trusted.
   */
  readonly deviceId: string;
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
  /** An own device's: the keys its check code was made with. Set once. */
  signingKeys?: SigningKeys;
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
  /** An own-device join to a trusted owner whose signature checked out. */
  readonly checkedBySignature: boolean;
  /** An own-device join's: the keys its check code is made with. */
  readonly signingKeys?: SigningKeys;
}

export interface Records {
  /** The entries this tab answered in a clipboard it owns, by member ID. */
  answered(clipboardId: string): ReadonlyMap<string, OwnerEntryRecord>;
  /** The clipboards this tab answered entries in. */
  answeredIds(): string[];
  addAnswer(clipboardId: string, record: OwnerEntryRecord): void;
  /** This tab's running attempt at joining `clipboardId`. */
  join(clipboardId: string): JoinRecord | undefined;
  startJoin(record: JoinRecord): void;
  /** Its user acted on the attempt: it stops counting. */
  decideJoin(record: JoinRecord): void;
  /** The attempt ended: its key pair goes, and it keeps counting. */
  endJoin(record: JoinRecord): void;
  /**
   * Holds an owner key for `clipboardId` while a join of it is decided, from
   * before its first wait, and returns the release. Undefined, and nothing
   * held, only when the key belongs to another clipboard ID: one whose
   * decision holds it now, or one any join this tab started went with
   * (docs/joining.md, "The signatures"). The same ID may claim it again.
   */
  claimOwnerKey(
    clipboardId: string,
    ownerPublicKey: Uint8Array,
  ): (() => void) | undefined;
  /**
   * Every attempt this tab took part in, across all clipboards, ended ones
   * included, and the starts reserved but not begun yet.
   */
  joinAttempts(): readonly Attempt[];
  /**
   * Holds a place for an attempt no click starts while its key pair is made,
   * so two starts can't both pass the joiner limit. Returns the release.
   */
  reserve(): () => void;
  /** Calls `fn` each time a user decides an attempt: the joiner limit may allow more. */
  onDecided(fn: () => void): void;
  /** The clipboard is gone: what this tab answered in it goes too. */
  forgetAnswers(clipboardId: string): void;
}

export function createRecords(): Records {
  const answered = new Map<string, Map<string, OwnerEntryRecord>>();
  const joins = new Map<string, JoinRecord>();
  // What the joiner limit counts outlives each attempt's key pair.
  const attempts: Attempt[] = [];
  const attemptOf = new WeakMap<JoinRecord, Attempt>();
  const reserved = new Set<Attempt>();
  const decidedListeners = new Set<() => void>();
  // Owner keys by the clipboard ID that holds them: claimed while a join is
  // decided, and every join's key, kept while the tab lives.
  const claimed = new Map<string, string>();
  const joinedUnder = new Map<string, string>();
  const none: ReadonlyMap<string, OwnerEntryRecord> = new Map();

  return {
    answered: (clipboardId) => answered.get(clipboardId) ?? none,

    answeredIds: () => [...answered.keys()],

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
      const key = toBase64Url(record.ownerPublicKey);
      if (!joinedUnder.has(key)) joinedUnder.set(key, record.clipboardId);
      const attempt: Attempt = {
        decidedByUser: record.decidedByUser,
        checkedBySignature: record.checkedBySignature,
      };
      attempts.push(attempt);
      attemptOf.set(record, attempt);
    },

    decideJoin(record) {
      record.decidedByUser = true;
      const attempt = attemptOf.get(record);
      if (attempt) attempt.decidedByUser = true;
      for (const fn of [...decidedListeners]) fn();
    },

    endJoin(record) {
      if (joins.get(record.clipboardId) === record) {
        joins.delete(record.clipboardId);
      }
    },

    claimOwnerKey(clipboardId, ownerPublicKey) {
      const key = toBase64Url(ownerPublicKey);
      const other = (id?: string) => id !== undefined && id !== clipboardId;
      if (other(claimed.get(key)) || other(joinedUnder.get(key))) return;
      if (claimed.has(key)) return () => {};
      claimed.set(key, clipboardId);
      return () => void claimed.delete(key);
    },

    joinAttempts: () => [...attempts, ...reserved],

    reserve() {
      const place: Attempt = {
        decidedByUser: false,
        checkedBySignature: false,
      };
      reserved.add(place);
      return () => void reserved.delete(place);
    },

    onDecided: (fn) => void decidedListeners.add(fn),

    forgetAnswers(clipboardId) {
      answered.delete(clipboardId);
    },
  };
}
