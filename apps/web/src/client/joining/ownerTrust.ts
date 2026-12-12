import type { Client } from '@connectrpc/connect';
import {
  bytesEqual,
  checkCode,
  type ClipboardKeyPair,
  commitmentMatches,
  toBase64Url,
  verifyMemberKey,
} from '@clipboard/crypto';
import {
  type Member,
  Member_Status,
  Member_Via,
  type PublicClipboardService,
} from '@clipboard/proto-gen';
import type { ClipboardsView } from '../clipboardsView.js';
import type { StreamReady } from '../ready.js';
import type { Tracking } from './answers.js';
import { ApproveError } from './outcomes.js';
import type { OwnerEntryRecord, Records } from './records.js';
import {
  type Account,
  listedName,
  type Standing,
  standingOf,
} from './trust.js';

/*
 * The owner tab's side of one of the account's own devices joining
 * (docs/joining.md, "My devices" and "What each tab checks itself"):
 *
 * - Its revealed key is checked against the kept commitment first
 *   (answers.ts), then here: a device on the trusted list must have signed it
 *   with the trusted key, never one the API lists. A device whose listed key
 *   differs from the trusted one, or whose signature doesn't check out, gets
 *   the `key-changed` warning and is never accepted by itself.
 * - Everything is about the device the entry named when the tab answered
 *   (`record.deviceId`). An entry that names another device later gets the
 *   warning, no code, and is never accepted or trusted.
 * - A device sends no signature while it doesn't trust this one. Unsigned, a
 *   trusted device is shown as a new one: the code on both screens, and Trust
 *   & accept. Otherwise the device's Trust <owner device> would have no code
 *   here to compare. A server that drops the signature only makes it a manual
 *   check, which counts toward the limit like any other.
 * - The check code covers both long-term signing keys: this device's own and
 *   the other's, trusted or listed. The keys are kept on the record once set.
 * - A trusted device whose signature checked out is accepted with no click:
 *   `checkedBySignature`, so it doesn't count toward the limit. Right before
 *   AcceptJoin, with no wait in between, the device must still be trusted with
 *   the key its signature checked out against. Its key is approved
 *   (`approvedKey`, items/keys.ts wraps only to it) only once AcceptJoin went
 *   through.
 * - Trust & accept is its user's action on a device a code was shown for: it
 *   trusts the kept device ID with the member signing key the code was made
 *   with, never later ones, then accepts. A device whose key changed is
 *   trusted again only this way (docs/transfer-protocol.md, "A changed key").
 */

type ClipboardClient = Client<typeof PublicClipboardService>;

export interface OwnerTrustDeps {
  client: ClipboardClient;
  ready: StreamReady;
  records: Records;
  view: ClipboardsView;
  account: Account;
  /** A member's key is approved now: its items' keys go to it. */
  onApproved?(id: string, memberId: string): void;
}

/**
 * An own device's checked key: its code, unless no signing key is known yet,
 * and for a trusted one, the trusted key its signature checked out against.
 */
export interface AccountCheck {
  code?: string;
  trust: Standing['state'];
  signedBy?: Uint8Array;
}

export interface OwnerTrust {
  /** Where a device stands now, by the trusted list. */
  standing(deviceId: string): Standing['state'];
  /**
   * What a check depends on besides the key: a check made with other inputs
   * is made again (the code stays: its keys are kept on the record).
   */
  stamp(record: OwnerEntryRecord, m: Member): string;
  /** Checks an own device's key, which matched its commitment. */
  check(
    id: string,
    record: OwnerEntryRecord,
    m: Member,
    key: Uint8Array,
    own: ClipboardKeyPair,
  ): Promise<AccountCheck>;
  /** Accepts a trusted device whose signature checked out, once. */
  autoAccept(
    id: string,
    memberId: string,
    key: Uint8Array,
    signedBy: Uint8Array,
    t: Tracking,
  ): void;
  /** Trust & accept, its user's action. Resolves once it's approved. */
  trustAndAccept(id: string, memberId: string, t: Tracking): Promise<void>;
}

export function createOwnerTrust(deps: OwnerTrustDeps): OwnerTrust {
  const { client, ready, records, view, account } = deps;

  const memberOf = (id: string, memberId: string) =>
    view.find(id)?.clipboard.members.find((x) => x.id === memberId);

  /** Still trusted, with the key its signature checked out against. */
  function trustedWith(deviceId: string, signedBy: Uint8Array): boolean {
    const now = standingOf(account, deviceId);
    return now.state === 'trusted' && bytesEqual(now.key, signedBy);
  }

  /**
   * The approval itself, shown while AcceptJoin is on its way, then the key
   * items/keys.ts wraps to. `streamId`: one the caller already has.
   */
  async function approve(
    id: string,
    record: OwnerEntryRecord,
    key: Uint8Array,
    t: Tracking,
    streamId?: string,
  ) {
    const { memberId } = record;
    t.approving.set(memberId, key);
    view.refresh(id);
    try {
      await client.acceptJoin({
        clipboardId: id,
        streamId: streamId ?? (await ready.streamId()),
        memberId,
      });
    } finally {
      t.approving.delete(memberId);
      view.refresh(id);
    }
    // Removed or turned down meanwhile: no key goes to it.
    if (record.revoked || t.refused.has(memberId)) return;
    record.approvedKey = key;
    view.refresh(id);
    deps.onApproved?.(id, memberId);
  }

  async function accept(
    id: string,
    memberId: string,
    key: Uint8Array,
    signedBy: Uint8Array,
    t: Tracking,
  ) {
    const record = records.answered(id).get(memberId);
    if (record === undefined) return;
    /** Whether the tab may accept it now. Checked again right before the call. */
    const may = () => {
      const m = memberOf(id, memberId);
      return (
        m?.status === Member_Status.PENDING &&
        bytesEqual(m.publicKey, key) &&
        m.deviceId === record.deviceId &&
        record.approvedKey === undefined &&
        !record.decidedByUser &&
        !record.revoked &&
        !t.refused.has(memberId) &&
        !t.approving.has(memberId) &&
        view.ownerKeyPairOf(id) !== undefined &&
        trustedWith(record.deviceId, signedBy)
      );
    };
    if (!may()) return;
    const streamId = await ready.streamId();
    // No wait between this check and the call: removed or untrusted
    // meanwhile, it isn't accepted.
    if (!may()) return;
    record.checkedBySignature = true;
    await approve(id, record, key, t, streamId);
  }

  return {
    standing: (deviceId) => standingOf(account, deviceId).state,

    stamp(record, m) {
      const { state, key } = standingOf(account, record.deviceId);
      const moved = m.deviceId === record.deviceId ? '' : 'moved:';
      return `${moved}${state}:${key === undefined ? '' : toBase64Url(key)}`;
    },

    async trustAndAccept(id, memberId, t) {
      const record = records.answered(id).get(memberId);
      if (record === undefined) throw new ApproveError('not-answered');
      if (record.via !== Member_Via.ACCOUNT) {
        throw new ApproveError('not-new-device');
      }
      const m = memberOf(id, memberId);
      if (m === undefined || m.publicKey.length === 0) {
        throw new ApproveError('not-revealed');
      }
      // Trusted under the device ID it was answered for, never a later one.
      if (m.deviceId !== record.deviceId) {
        throw new ApproveError('device-changed');
      }
      const key = new Uint8Array(m.publicKey);
      if (!(await commitmentMatches(record.commitment, id, key))) {
        throw new ApproveError('key-mismatch');
      }
      if (m.status !== Member_Status.PENDING || t.approving.has(memberId)) {
        throw new ApproveError('not-waiting');
      }
      if (t.refused.has(memberId)) throw new ApproveError('rejected');
      // Only a device a code was shown for (new, or trusted again the way a
      // new one is), with the keys the code was made with.
      const c = t.checks.get(memberId);
      const shown =
        c !== undefined &&
        bytesEqual(c.key, key) &&
        c.result !== undefined &&
        c.result !== 'mismatch' &&
        c.result.trust !== 'trusted' &&
        c.result.code !== undefined;
      const keys = record.signingKeys;
      if (!shown || keys === undefined) {
        throw new ApproveError('not-new-device');
      }
      // Its user's now: the tab no longer accepts it by itself.
      record.decidedByUser = true;
      const name = listedName(account, record.deviceId, m.info?.name ?? '');
      await account.trust({
        deviceId: record.deviceId,
        signingPublicKey: new Uint8Array(keys.member),
        name,
      });
      await approve(id, record, key, t);
    },

    async check(id, record, m, key, own) {
      // Another device than the one it was answered for: never this one's.
      if (m.deviceId !== record.deviceId) return { trust: 'key-changed' };
      const standing = standingOf(account, record.deviceId);
      let trust = standing.state;
      let signedBy: Uint8Array | undefined;
      const signature = m.keySignature ?? new Uint8Array();
      if (standing.state === 'trusted' && signature.length === 0) {
        // Unsigned: the device doesn't trust this one (or the server dropped
        // the signature). A code on both screens, as for a new device.
        trust = 'new';
      } else if (standing.state === 'trusted') {
        const signed = await verifyMemberKey(
          standing.key,
          signature,
          id,
          record.deviceId,
          key,
        );
        if (signed) signedBy = standing.key;
        else trust = 'key-changed';
      }
      if (record.signingKeys === undefined && standing.key !== undefined) {
        record.signingKeys = {
          owner: new Uint8Array(account.signingPublicKey()),
          member: standing.key,
        };
      }
      const signingKeys = record.signingKeys;
      if (signingKeys === undefined) return { trust };
      const code = await checkCode({
        clipboardId: id,
        ownerPublicKey: own.publicKey,
        memberPublicKey: key,
        ownerNonce: record.nonce,
        signingKeys,
      });
      return signedBy ? { code, trust, signedBy } : { code, trust };
    },

    autoAccept(id, memberId, key, signedBy, t) {
      // A failed call is tried again on a later snapshot.
      accept(id, memberId, key, signedBy, t).catch(() => undefined);
    },
  };
}
