import { type Client, Code, ConnectError } from '@connectrpc/connect';
import { bytesEqual, commitmentMatches } from '@clipboard/crypto';
import {
  Member_Status,
  Member_Via,
  type PublicClipboardService,
} from '@clipboard/proto-gen';
import type { StreamReady } from '../ready';
import type { ClipboardState } from '../types';
import { awaitsLetIn } from './answers';
import { ApproveError } from './outcomes';
import type { OwnerJoining } from './owner';
import type { Records } from './records';

/*
 * The owner tab's invite actions (owner.ts). Let in is the tab's own check of
 * an invite its tab accepted: the revealed key against the commitment it kept
 * (docs/joining.md: the owner tab sends it no key before that click). It
 * makes no call, since the API alone can't be trusted with the acceptance.
 */

export interface OwnerInvitesDeps {
  client: Client<typeof PublicClipboardService>;
  ready: StreamReady;
  records: Records;
  /** The clipboard, if this tab owns it; else throws. */
  ownerOf(id: string): ClipboardState;
  /** Whether its user or the tab turned the entry down. */
  refused(id: string, memberId: string): boolean;
  /** Its user turned the entry down. */
  refuse(id: string, memberId: string): void;
  /** Its user decided an entry. */
  decided(id: string): void;
  onApproved?(id: string, memberId: string): void;
}

export function ownerInvites(
  deps: OwnerInvitesDeps,
): Pick<OwnerJoining, 'letIn' | 'invite' | 'cancelInvite'> {
  const { client, ready, records, ownerOf } = deps;

  return {
    async letIn(id, memberId) {
      const s = ownerOf(id);
      const record = records.answered(id).get(memberId);
      if (record === undefined) {
        throw new ApproveError('not-answered');
      }
      const m = s.clipboard.members.find((x) => x.id === memberId);
      if (m === undefined || m.publicKey.length === 0) {
        throw new ApproveError('not-revealed');
      }
      const key = new Uint8Array(m.publicKey);
      if (!(await commitmentMatches(record.commitment, id, key))) {
        throw new ApproveError('key-mismatch');
      }
      // Only an invite its tab accepted, and only once, as it shows now.
      const now = ownerOf(id).clipboard.members.find((x) => x.id === memberId);
      const same = now !== undefined && bytesEqual(now.publicKey, key);
      if (!same || !awaitsLetIn(now, record)) {
        throw new ApproveError('not-waiting');
      }
      if (deps.refused(id, memberId)) {
        throw new ApproveError('rejected');
      }
      record.approvedKey = key;
      deps.decided(id);
      deps.onApproved?.(id, memberId);
    },

    async invite(id, deviceId) {
      ownerOf(id);
      await client.inviteDevice({
        clipboardId: id,
        streamId: await ready.streamId(),
        deviceId,
      });
    },

    async cancelInvite(id, memberId) {
      const s = ownerOf(id);
      const m = s.clipboard.members.find((x) => x.id === memberId);
      const waiting =
        m?.status === Member_Status.INVITED ||
        m?.status === Member_Status.PENDING;
      if (m?.via !== Member_Via.INVITE || !waiting) {
        throw new Error('No invite to cancel here.');
      }
      deps.refuse(id, memberId);
      try {
        await client.declineJoin({
          clipboardId: id,
          streamId: await ready.streamId(),
          memberId,
        });
      } catch (err) {
        // Ended already: nothing left to withdraw.
        if (ConnectError.from(err).code !== Code.FailedPrecondition) {
          throw err;
        }
      }
    },
  };
}
