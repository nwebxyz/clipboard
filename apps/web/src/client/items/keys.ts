import type { Client } from '@connectrpc/connect';
import {
  bytesEqual,
  type ClipboardKeyPair,
  unwrapContentKey,
  type WrapContext,
} from '@clipboard/crypto';
import {
  type Member,
  Member_Status,
  type PublicItemService,
} from '@clipboard/proto-gen';
import type { ItemsView } from '../clipboardsView';
import type { JoinRecord, OwnerEntryRecord, Records } from '../joining/records';
import type { StreamReady } from '../ready';
import { isFinal, type Known } from './memory';
import type { ItemSeal } from './seal';

/*
 * Whose keys each item gets (docs/items.md, "Whose keys go in CreateItem"),
 * decided only from what this tab kept itself, never from what a snapshot
 * says about a member's `via` or role:
 *
 * - The owner tab wraps a content key only to `approvedKey`, the key its user
 *   approved (Approve) or let in (Let in), and only while the server shows
 *   that member JOINED with exactly that key. A member whose key changed, an
 *   invite not let in yet, and a waiting entry get nothing.
 * - A member tab wraps to the owner key it received before it committed
 *   (JoinRecord.ownerPublicKey), once it has joined.
 *
 * Unwrapping uses the same kept keys: the owner a member's `approvedKey`, a
 * member its kept owner key. The owner tab also fills in, by itself, keys for
 * approved members its live items lack (AddItemKeys).
 */

type ItemClient = Client<typeof PublicItemService>;

/** A key for CreateItem: `memberId` for the owner's, none for a member's. */
export interface CreateKey {
  memberId?: string;
  wrappedKey: Uint8Array<ArrayBuffer>;
}

/** An owner's key as wrapped, with the member key it was wrapped to. */
export interface WrappedKey extends CreateKey {
  readerKey?: Uint8Array;
}

/**
 * The key a member was approved or let in with, while the server shows that
 * member JOINED with exactly that key and this tab hasn't revoked it (removed,
 * or seen its entry end); otherwise undefined.
 */
export function approvedKeyOf(
  record: OwnerEntryRecord | undefined,
  m: Member,
): Uint8Array | undefined {
  const key = record?.approvedKey;
  if (key === undefined || record?.revoked !== false) {
    return undefined;
  }
  if (m.status !== Member_Status.JOINED) {
    return undefined;
  }
  return bytesEqual(m.publicKey, key) ? key : undefined;
}

export interface ItemKeysDeps {
  client: ItemClient;
  ready: StreamReady;
  records: Records;
  view: ItemsView;
}

export interface ItemKeys {
  /** The owner key pair, while this tab owns the open clipboard. */
  owner(clipboardId: string): ClipboardKeyPair | undefined;
  /** This tab's join, once it has joined. */
  joined(clipboardId: string): JoinRecord | undefined;
  /** CreateItem's keys. Throws when this tab may not send here. */
  forCreate(clipboardId: string, seal: ItemSeal): Promise<WrappedKey[]>;
  /**
   * Right before CreateItem goes out: the keys still meant for their member.
   * One wrapped for a member removed, gone or changed since is dropped.
   */
  recheck(clipboardId: string, keys: readonly WrappedKey[]): CreateKey[];
  /** The content key of someone else's item, or undefined when it can't be had. */
  unwrap(k: Known): Promise<Uint8Array | undefined>;
  /** Owner: AddItemKeys for each approved member its live items lack. */
  fill(clipboardId: string, own: readonly Known[]): void;
  forget(clipboardId: string): void;
}

export function createItemKeys(deps: ItemKeysDeps): ItemKeys {
  const { client, ready, records, view } = deps;
  /** Keys sent per clipboard: `memberId itemId`, so none goes twice. */
  const sent = new Map<string, Set<string>>();

  function owner(id: string) {
    const s = view.find(id);
    return s?.role === 'owner' ? view.ownerKeyPairOf(id) : undefined;
  }

  function joined(id: string) {
    const s = view.find(id);
    const record = records.join(id);
    const ok = s?.role === 'member' && s.join?.phase === 'joined';
    return ok ? record : undefined;
  }

  /** Each member this tab may give keys to, with the key it was approved with. */
  function approved(id: string): { memberId: string; key: Uint8Array }[] {
    const answered = records.answered(id);
    const members = view.find(id)?.clipboard.members ?? [];
    return members.flatMap((m) => {
      const key = approvedKeyOf(answered.get(m.id), m);
      return key ? [{ memberId: m.id, key }] : [];
    });
  }

  /** Whether `key` is still the one `memberId` may get keys for. */
  function stillApproved(id: string, memberId: string, key: Uint8Array) {
    return approved(id).some(
      (a) => a.memberId === memberId && bytesEqual(a.key, key),
    );
  }

  const ctxOf = (id: string, uploader: Uint8Array, reader: Uint8Array) =>
    ({
      clipboardId: id,
      uploaderPublicKey: uploader,
      readerPublicKey: reader,
    }) satisfies WrapContext;

  function sentIn(id: string): Set<string> {
    let set = sent.get(id);
    if (set === undefined) {
      set = new Set();
      sent.set(id, set);
    }
    return set;
  }

  async function addKeys(id: string, memberId: string, items: Known[]) {
    const marks = items.map((k) => `${memberId} ${k.item.id}`);
    try {
      const pair = owner(id);
      const reader = approved(id).find((a) => a.memberId === memberId)?.key;
      if (pair === undefined || reader === undefined) {
        throw new Error('gone');
      }
      const ctx = ctxOf(id, pair.publicKey, reader);
      const keys = [];
      for (const k of items) {
        if (k.seal === undefined) {
          continue;
        }
        keys.push({
          itemId: k.item.id,
          wrappedKey: await k.seal.wrapFor(pair.privateKey, ctx),
        });
      }
      if (keys.length === 0) {
        return;
      }
      const streamId = await ready.streamId();
      // Checked again right before it goes: a member removed, or seen to
      // leave, while the keys were wrapped or the stream was away gets none.
      if (owner(id) !== pair || !stillApproved(id, memberId, reader)) {
        throw new Error('No longer approved.');
      }
      await client.addItemKeys({ clipboardId: id, streamId, memberId, keys });
    } catch {
      // Not sent: the next snapshot or item event tries again.
      for (const mark of marks) {
        sent.get(id)?.delete(mark);
      }
    }
  }

  return {
    owner,
    joined,

    async forCreate(id, seal) {
      const pair = owner(id);
      if (pair) {
        const keys: WrappedKey[] = [];
        for (const a of approved(id)) {
          const ctx = ctxOf(id, pair.publicKey, a.key);
          keys.push({
            memberId: a.memberId,
            wrappedKey: await seal.wrapFor(pair.privateKey, ctx),
            readerKey: a.key,
          });
        }
        return keys;
      }
      const join = joined(id);
      if (join === undefined) {
        throw new Error('This tab may not send here.');
      }
      const ctx = ctxOf(id, join.keyPair.publicKey, join.ownerPublicKey);
      return [{ wrappedKey: await seal.wrapFor(join.keyPair.privateKey, ctx) }];
    },

    recheck(id, keys) {
      return keys.flatMap(({ memberId, wrappedKey, readerKey }) => {
        // A member's key for the owner: nothing to revoke.
        if (memberId === undefined) {
          return [{ wrappedKey }];
        }
        const ok = readerKey && stillApproved(id, memberId, readerKey);
        return ok ? [{ memberId, wrappedKey }] : [];
      });
    },

    async unwrap(k) {
      const wrapped = k.item.wrappedKey;
      const id = k.clipboardId;
      if (wrapped === undefined || wrapped.length === 0) {
        return undefined;
      }
      let own: ClipboardKeyPair | undefined;
      let uploader: Uint8Array | undefined;
      let reader: Uint8Array | undefined;
      const pair = owner(id);
      const memberId = k.item.memberId;
      if (pair && memberId !== undefined) {
        // A member's item: wrapped with the key this tab approved, whatever
        // key the snapshot shows for that member now.
        own = pair;
        uploader = records.answered(id).get(memberId)?.approvedKey;
        reader = pair.publicKey;
      } else if (memberId === undefined) {
        const join = joined(id);
        own = join?.keyPair;
        uploader = join?.ownerPublicKey;
        reader = join?.keyPair.publicKey;
      }
      if (own === undefined || uploader === undefined || !reader) {
        return undefined;
      }
      try {
        const ctx = ctxOf(id, uploader, reader);
        return await unwrapContentKey(wrapped, own.privateKey, uploader, ctx);
      } catch {
        return undefined;
      }
    },

    fill(id, own) {
      if (owner(id) === undefined) {
        return;
      }
      const live = own.filter(
        (k) =>
          k.mine &&
          k.bound &&
          !k.ended &&
          k.seal !== undefined &&
          k.upload?.failed === undefined &&
          !isFinal(k.item.state),
      );
      if (live.length === 0) {
        return;
      }
      const marks = sentIn(id);
      for (const { memberId } of approved(id)) {
        const missing = live.filter(
          (k) =>
            !k.item.readers.some((r) => r.memberId === memberId) &&
            !marks.has(`${memberId} ${k.item.id}`),
        );
        if (missing.length === 0) {
          continue;
        }
        // Marked before the first await, so no second call starts meanwhile.
        for (const k of missing) {
          marks.add(`${memberId} ${k.item.id}`);
        }
        void addKeys(id, memberId, missing);
      }
    },

    forget: (id) => void sent.delete(id),
  };
}
