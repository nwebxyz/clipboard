import {
  type Clipboard,
  Clipboard_Viewer,
  type Member,
  Member_Status,
} from '@clipboard/proto-gen';
import type { ActivityViewer } from '@clipboard/protocol';
import type { ClipboardState, MemberView } from './types.js';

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

/** The tab's role. A stub (closed, reason unknown) has no viewer: the role stays. */
export function roleOf(
  c: Clipboard,
  existing: ClipboardState | undefined,
): ClipboardState['role'] {
  if (c.viewer === Clipboard_Viewer.UNKNOWN && existing) return existing.role;
  return ROLES[c.viewer] ?? 'none';
}

// The joining tasks fill in check codes, clicks and warnings.
export function memberView(member: Member): MemberView {
  return { member, needsClick: false, awaitingLetIn: false, newDevice: false };
}

/** Whose log this is, or undefined for a tab that isn't in the clipboard. */
export function logViewer(
  role: ClipboardState['role'],
  c: Clipboard,
): ActivityViewer | undefined {
  if (role === 'owner') return { role: 'owner' };
  if (role !== 'member') return undefined;
  // A member tab sees only its own device's entries: the live one, else the last.
  const own = c.members.find((m) => LIVE.has(m.status)) ?? c.members.at(-1);
  return own && { role: 'member', memberId: own.id };
}
