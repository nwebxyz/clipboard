import { type EntryKeys, memorySeenIndex, type SeenIndex } from './seenIndex';

/*
 * The open-invite index (docs/joining.md, "What each store holds"): the
 * invites no tab holds yet, each with when its device was last confirmed
 * online. The close sweep cancels the ones whose device has been offline for
 * PRESENCE_TTL.
 */

export interface OpenInvite {
  readonly clipboardId: string;
  readonly memberId: string;
  readonly deviceId: string;
}

export type OpenInviteStore = SeenIndex<OpenInvite>;

/** An invite as one index entry: its three IDs, none of which holds a `/`. */
export const inviteKeys: EntryKeys<OpenInvite> = {
  toKey: (invite) =>
    `${invite.clipboardId}/${invite.memberId}/${invite.deviceId}`,
  fromKey(key) {
    const [clipboardId, memberId, deviceId, ...rest] = key.split('/');
    if (!clipboardId || !memberId || !deviceId || rest.length > 0) {
      return undefined;
    }
    return { clipboardId, memberId, deviceId };
  },
};

/** An in-memory OpenInviteStore for unit tests. Never used by a running API. */
export const memoryOpenInviteStore = (): OpenInviteStore =>
  memorySeenIndex(inviteKeys);
