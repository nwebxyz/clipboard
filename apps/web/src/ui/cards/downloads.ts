import { Item_State, Member_Status, MemberState } from '@clipboard/proto-gen';
import type { ClipboardState, ItemState } from '../../client/types';
import { t } from '../../i18n';
import { unknownDevice } from '../deviceInfo';

/*
 * Who has downloaded what this tab sent, for the item's row (docs/items.md,
 * "Downloading"): the owner's items by its members, a member's by the owner.
 * The names are those the activity log shows. A reader that has gone keeps
 * its place among those who downloaded: the log remembers it, though the
 * item lists only who holds a key now.
 */

export interface Downloads {
  /** Who has all of it, in the order they got it. */
  done: string[];
  /** Whose first download is under way. */
  running: string[];
}

/** The reader's name. No ID: the owner. */
function nameOf(s: ClipboardState, memberId: string | undefined): string {
  if (memberId === undefined) {
    return s.clipboard.owner?.info?.name || unknownDevice();
  }
  return (
    s.members.find((v) => v.member.id === memberId)?.member.info?.name ||
    s.departed?.find((d) => d.memberId === memberId)?.name ||
    unknownDevice()
  );
}

/** Whether the reader's tab is still there: one that went away never says its download stopped. */
function isActive(s: ClipboardState, memberId: string | undefined): boolean {
  if (memberId === undefined) {
    return s.clipboard.ownerState === MemberState.ACTIVE;
  }
  const member = s.members.find((v) => v.member.id === memberId)?.member;
  return (
    member?.status === Member_Status.JOINED &&
    member.state === MemberState.ACTIVE
  );
}

/** Undefined for an item someone else sent, and while nobody has asked for it. */
export function downloadsOf(
  s: ClipboardState,
  { item, mine }: ItemState,
): Downloads | undefined {
  if (!mine || item.state !== Item_State.READY) {
    return undefined;
  }
  // As in Item.Reader, an empty ID is the owner.
  const readers = item.readers.map((r) => ({
    ...r,
    memberId: r.memberId === '' ? undefined : r.memberId,
  }));
  const done = new Set([
    ...s.log
      .filter((e) => e.kind === 'downloaded' && e.itemId === item.id)
      .map((e) => e.memberId),
    ...readers.filter((r) => r.downloadedAt).map((r) => r.memberId),
  ]);
  const running = readers
    .filter((r) => r.downloadingSince && !done.has(r.memberId))
    .map((r) => r.memberId)
    .filter((id) => isActive(s, id));
  if (done.size === 0 && running.length === 0) {
    return undefined;
  }
  return {
    done: [...done].map((id) => nameOf(s, id)),
    running: running.map((id) => nameOf(s, id)),
  };
}

/** `Kiwi`, `Kiwi and Plum`, `Kiwi and 2 more`. */
export function namesOf([first = '', ...rest]: readonly string[]): string {
  if (rest.length === 0) {
    return first;
  }
  return rest.length === 1
    ? t('format.twoNames', { first, second: rest[0] })
    : t('format.moreNames', { first, count: rest.length });
}
