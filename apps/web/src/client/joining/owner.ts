import type { Client } from '@connectrpc/connect';
import { commitmentMatches } from '@clipboard/crypto';
import {
  Clipboard_State,
  type Member,
  Member_Status,
  Member_Via,
  type PublicClipboardService,
} from '@clipboard/proto-gen';
import type { ClipboardsView } from '../clipboardsView.js';
import type { StreamReady } from '../ready.js';
import type { ClipboardState } from '../types.js';
import { createAnswers, isWaiting } from './answers.js';
import { ApproveError } from './outcomes.js';
import { ownerInvites } from './ownerInvites.js';
import { createOwnerTrust } from './ownerTrust.js';
import type { OwnerEntryRecord, Records } from './records.js';
import { ownerRow } from './rows.js';
import type { Account } from './trust.js';

/*
 * The owner tab's side of joining (docs/joining.md, "What each tab checks
 * itself"). answers.ts answers and checks by itself; rows.ts shows what the
 * tab knows on each row; here are its user's actions.
 *
 * Approve takes only a waiting entry (PENDING, not an invite or an own
 * device) whose revealed key matches the commitment the tab kept, and never
 * one its user or the tab turned down, whatever the snapshot shows. An own
 * device is ownerTrust.ts's: accepted by itself when trusted, else Trust &
 * accept. The key counts as approved
 * (`approvedKey`, the only key items/keys.ts wraps to) only once AcceptJoin went
 * through. Let in is the same check for an invite the invited tab accepted
 * (ownerInvites.ts).
 *
 * The tab owns a clipboard only while it holds the owner key pair, which
 * only a clipboard it made or adopted has (keyring.ts); never the snapshot's
 * viewer.
 */

type ClipboardClient = Client<typeof PublicClipboardService>;

/** Statuses an entry ends in. */
const ENDED = new Set([
  Member_Status.REJECTED,
  Member_Status.DECLINED,
  Member_Status.CANCELLED,
  Member_Status.LEFT,
  Member_Status.REMOVED,
]);

export interface OwnerJoiningDeps {
  client: ClipboardClient;
  ready: StreamReady;
  records: Records;
  view: ClipboardsView;
  account: Account;
  /** `memberId` was approved or let in: its key is `approvedKey` now. */
  onApproved?(id: string, memberId: string): void;
}

export interface OwnerJoining {
  decorate(s: ClipboardState): ClipboardState;
  onSnapshot(s: ClipboardState): void;
  forget(id: string): void;
  approve(id: string, memberId: string): Promise<void>;
  /** Trust & accept: trusts a new own device, then accepts it. */
  trustAndAccept(id: string, memberId: string): Promise<void>;
  reject(id: string, memberId: string): Promise<void>;
  showCheckCode(id: string, memberId: string): Promise<void>;
  removeMember(id: string, memberId: string): Promise<void>;
  /**
   * A device removed from the account: out of every clipboard this tab owns
   * that it's in or waits for. Revoked at once; the calls go when they can.
   */
  removeDevice(deviceId: string): void;
  /** Let in: the tab's own approval of an invite its tab accepted. No call. */
  letIn(id: string, memberId: string): Promise<void>;
  invite(id: string, deviceId: string): Promise<void>;
  cancelInvite(id: string, memberId: string): Promise<void>;
}

export function createOwnerJoining(deps: OwnerJoiningDeps): OwnerJoining {
  const { client, ready, records, view } = deps;
  const trust = createOwnerTrust(deps);
  const answers = createAnswers({ ...deps, trust });

  const owns = (id: string) => view.ownerKeyPairOf(id) !== undefined;
  /** Entries removeDevice took out: revoked, and the API asked to end them. */
  const takenOut = new WeakSet<OwnerEntryRecord>();

  function ownerOf(id: string): ClipboardState {
    const s = view.find(id);
    if (s?.role !== 'owner' || !owns(id)) throw new ApproveError('not-owner');
    return s;
  }

  function onSnapshot(s: ClipboardState) {
    const id = s.clipboard.id;
    if (s.clipboard.state === Clipboard_State.CLOSED) {
      // Closed for good: keyring.ts never lets it open or be owned again,
      // so nothing answers these entries a second time.
      answers.forget(id);
      records.forgetAnswers(id);
      return;
    }
    if (s.role !== 'owner' || !owns(id)) return;
    revokeEnded(id, s.clipboard.members);
    answers.onSnapshot(id, s.clipboard);
  }

  /**
   * An entry the snapshot shows ended gets no key again, even if a later one
   * shows it JOINED (docs/items.md: leaving or being removed deletes its keys).
   */
  function revokeEnded(id: string, members: readonly Member[]) {
    const answered = records.answered(id);
    for (const m of members) {
      const record = answered.get(m.id);
      if (record && ENDED.has(m.status)) record.revoked = true;
    }
  }

  /** Its user decided an entry: the rows change, and a waiting one may be answered. */
  function decided(id: string) {
    view.refresh(id);
    const s = view.find(id);
    if (s) onSnapshot(s);
  }

  /** The user's decision, kept even when the API later shows it otherwise. */
  function refuse(id: string, memberId: string) {
    answers.trackingOf(id).refused.add(memberId);
    const record = records.answered(id).get(memberId);
    if (record) record.decidedByUser = true;
    decided(id);
  }

  async function streamCall(id: string, memberId: string) {
    return { clipboardId: id, streamId: await ready.streamId(), memberId };
  }

  async function reject(id: string, memberId: string) {
    ownerOf(id);
    refuse(id, memberId);
    await client.declineJoin(await streamCall(id, memberId));
  }

  async function removeMember(id: string, memberId: string) {
    ownerOf(id);
    // Revoked at once, whatever the API does with the call: no key goes to
    // it from now on, not even one wrapped before this (items/keys.ts).
    const record = records.answered(id).get(memberId);
    if (record) record.revoked = true;
    refuse(id, memberId);
    await client.removeMember(await streamCall(id, memberId));
  }

  return {
    decorate(s) {
      const id = s.clipboard.id;
      if (s.role !== 'owner' || !owns(id)) return s;
      const ctx = {
        answered: records.answered(id),
        tracking: answers.peek(id),
        standing: trust.standing,
      };
      return {
        ...s,
        members: s.clipboard.members.map((m) => ownerRow(m, ctx)),
      };
    },

    onSnapshot,

    forget(id) {
      answers.forget(id);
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
      // Only a waiting request: an invite is the invited tab's to accept. An
      // invite by what the tab kept when it answered, whatever it shows now.
      if (
        m.status !== Member_Status.PENDING ||
        record.via === Member_Via.INVITE
      ) {
        throw new ApproveError('not-waiting');
      }
      if (record.via === Member_Via.ACCOUNT) {
        throw new ApproveError('own-device');
      }
      // Turned down by its user or the tab: never approved, whatever it shows.
      const t = answers.trackingOf(id);
      if (t.refused.has(memberId)) throw new ApproveError('rejected');
      // Shown as approved while AcceptJoin is on its way, approved once it
      // went through.
      t.approving.set(memberId, key);
      try {
        await client.acceptJoin(await streamCall(id, memberId));
      } catch (err) {
        t.approving.delete(memberId);
        view.refresh(id);
        throw err;
      }
      record.approvedKey = key;
      record.decidedByUser = true;
      t.approving.delete(memberId);
      decided(id);
      deps.onApproved?.(id, memberId);
    },

    async trustAndAccept(id, memberId) {
      ownerOf(id);
      await trust.trustAndAccept(id, memberId, answers.trackingOf(id));
      decided(id);
    },

    reject,

    async showCheckCode(id, memberId) {
      const s = ownerOf(id);
      const m = s.clipboard.members.find((x) => x.id === memberId);
      if (m === undefined || !isWaiting(m)) {
        throw new Error('Nothing to answer for this request.');
      }
      if (records.answered(id).has(memberId)) return;
      const sent = answers.answer(id, m);
      view.refresh(id);
      await sent;
    },

    removeMember,

    removeDevice(deviceId) {
      // Every entry of that device revoked and turned down at once, whatever
      // the snapshot shows: a server may hide an entry, then show it JOINED.
      // Each entry once: called again, only those answered since.
      const calls: Promise<unknown>[] = [];
      for (const id of records.answeredIds()) {
        if (!owns(id)) continue;
        const members = view.find(id)?.clipboard.members ?? [];
        for (const r of records.answered(id).values()) {
          if (r.deviceId !== deviceId || takenOut.has(r)) continue;
          takenOut.add(r);
          r.revoked = true;
          refuse(id, r.memberId);
          // Then the API is asked to end it, by what the entry shows.
          const status = members.find((x) => x.id === r.memberId)?.status;
          if (status !== undefined && ENDED.has(status)) continue;
          const end = async () => {
            const req = await streamCall(id, r.memberId);
            return status === Member_Status.PENDING
              ? client.declineJoin(req)
              : client.removeMember(req);
          };
          calls.push(end());
        }
      }
      // Not waited for: they need the stream, which may be down.
      void Promise.allSettled(calls);
    },

    ...ownerInvites({
      ...deps,
      ownerOf,
      refused: (id, memberId) => answers.trackingOf(id).refused.has(memberId),
      refuse,
      decided,
    }),
  };
}
