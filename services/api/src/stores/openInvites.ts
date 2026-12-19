/*
 * The open-invite index (docs/joining.md, "What each store holds"): the
 * invites no tab holds yet, each with when its device was last confirmed
 * online. The close sweep reads the ones confirmed longest ago, confirms
 * them again while their device is online, and cancels them once it's been
 * offline for PRESENCE_TTL. A plain index of IDs: what an invite is lives in
 * its MemberRecord.
 */

export interface OpenInvite {
  readonly clipboardId: string;
  readonly memberId: string;
  readonly deviceId: string;
}

export interface OpenInviteStore {
  /** Adds an invite whose device was confirmed online at `seenAt`. */
  add(invite: OpenInvite, seenAt: number): Promise<void>;
  /** The invites last confirmed online at or before `before`, longest ago first, at most `limit`. */
  due(before: number, limit: number): Promise<OpenInvite[]>;
  /** Moves an invite's last confirmation to `seenAt`, if it's still in the index. */
  seen(invite: OpenInvite, seenAt: number): Promise<void>;
  remove(invite: OpenInvite): Promise<void>;
}

/** An invite as one index entry: its three IDs, none of which holds a `/`. */
export function inviteKey(invite: OpenInvite): string {
  return `${invite.clipboardId}/${invite.memberId}/${invite.deviceId}`;
}

export function inviteFromKey(key: string): OpenInvite | undefined {
  const [clipboardId, memberId, deviceId, ...rest] = key.split('/');
  if (!clipboardId || !memberId || !deviceId || rest.length > 0) {
    return undefined;
  }
  return { clipboardId, memberId, deviceId };
}

/** An in-memory OpenInviteStore for unit tests. Never used by a running API. */
export function memoryOpenInviteStore(): OpenInviteStore {
  const invites = new Map<string, number>();
  return {
    async add(invite, seenAt) {
      invites.set(inviteKey(invite), seenAt);
    },
    async due(before, limit) {
      return [...invites.entries()]
        .filter(([, at]) => at <= before)
        .sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1))
        .slice(0, limit)
        .flatMap(([key]) => inviteFromKey(key) ?? []);
    },
    async seen(invite, seenAt) {
      const key = inviteKey(invite);
      if (invites.has(key)) {
        invites.set(key, seenAt);
      }
    },
    async remove(invite) {
      invites.delete(inviteKey(invite));
    },
  };
}
