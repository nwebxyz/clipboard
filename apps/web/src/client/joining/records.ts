import { type ClipboardKeyPair, toBase64Url } from '@clipboard/crypto';
import type { Member_Via } from '@clipboard/proto-gen';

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
  /** Its user pressed Trust & accept: the tab no longer accepts it by itself. */
  trustedByUser: boolean;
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
  /** An own-device join's: the keys its check code is made with. */
  readonly signingKeys?: SigningKeys;
}

export interface Records {
  /** The entries this tab answered in a clipboard it owns, by member ID. */
  answered(clipboardId: string): ReadonlyMap<string, OwnerEntryRecord>;
  addAnswer(clipboardId: string, record: OwnerEntryRecord): void;
  /** This tab's running attempt at joining `clipboardId`. */
  join(clipboardId: string): JoinRecord | undefined;
  startJoin(record: JoinRecord): void;
  /** The attempt ended: its key pair goes. */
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
  /** The clipboard is gone: what this tab answered in it goes too. */
  forgetAnswers(clipboardId: string): void;
}

export function createRecords(): Records {
  const answered = new Map<string, Map<string, OwnerEntryRecord>>();
  const joins = new Map<string, JoinRecord>();
  // Owner keys by the clipboard ID that holds them: claimed while a join is
  // decided, and every join's key, kept while the tab lives.
  const claimed = new Map<string, string>();
  const joinedUnder = new Map<string, string>();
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
      const key = toBase64Url(record.ownerPublicKey);
      if (!joinedUnder.has(key)) joinedUnder.set(key, record.clipboardId);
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

    forgetAnswers(clipboardId) {
      answered.delete(clipboardId);
    },
  };
}
