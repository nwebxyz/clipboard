import {
  type Clipboard,
  Clipboard_Viewer,
  type Member,
  Member_Status,
} from '@clipboard/proto-gen';
import type { ActivityViewer } from '@clipboard/protocol';
import type { ClipboardState, MemberView } from './types';

/* How a clipboard snapshot reads for this tab: its role, members and log. */

const ROLES: Partial<Record<Clipboard_Viewer, ClipboardState['role']>> = {
  [Clipboard_Viewer.OWNER]: 'owner',
  [Clipboard_Viewer.MEMBER]: 'member',
  [Clipboard_Viewer.OTHER_TAB]: 'other-tab',
  [Clipboard_Viewer.NONE]: 'none',
};

const LIVE = new Set([
  Member_Status.INVITED,
  Member_Status.PENDING,
  Member_Status.JOINED,
]);

/**
 * The tab's role. A stub (closed, reason unknown) has no viewer: the role
 * stays. A member tab whose entry ended (rejected, cancelled, left, removed)
 * is in it no more: `none`, though the API still shows it its entry a while.
 */
export function roleOf(
  c: Clipboard,
  existing: ClipboardState | undefined,
): ClipboardState['role'] {
  if (c.viewer === Clipboard_Viewer.UNKNOWN && existing) {
    return existing.role;
  }
  if (c.viewer === Clipboard_Viewer.MEMBER) {
    return c.members.some((m) => LIVE.has(m.status)) ? 'member' : 'none';
  }
  return ROLES[c.viewer] ?? 'none';
}

/** A member row as the snapshot has it; joining/owner.ts adds what the tab knows. */
export function memberView(member: Member): MemberView {
  return { member, awaitingLetIn: false, newDevice: false };
}

/** Whose log this is, or undefined for a tab that isn't in the clipboard. */
export function logViewer(
  role: ClipboardState['role'],
  c: Clipboard,
): ActivityViewer | undefined {
  if (role === 'owner') {
    return { role: 'owner' };
  }
  if (role !== 'member') {
    return undefined;
  }
  // A member tab sees only its own device's entries: the live one, else the last.
  const own = c.members.find((m) => LIVE.has(m.status)) ?? c.members.at(-1);
  return own && { role: 'member', memberId: own.id };
}
