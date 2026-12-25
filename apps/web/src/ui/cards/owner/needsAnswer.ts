import { Member_Status, Member_Via } from '@clipboard/proto-gen';
import type { MemberView } from '../../../client/types';

/**
 * Whether a member's row waits for this device's user: a request to approve,
 * a new device of the account to trust, or an accepted invite to let in. An
 * invite nobody answered yet and a known device joining on its own don't.
 */
export function needsAnswer({
  member: m,
  awaitingLetIn,
  newDevice,
}: MemberView): boolean {
  if (m.status === Member_Status.JOINED) {
    return awaitingLetIn;
  }
  if (m.status !== Member_Status.PENDING || m.via === Member_Via.INVITE) {
    return false;
  }
  return m.via !== Member_Via.ACCOUNT || newDevice;
}
