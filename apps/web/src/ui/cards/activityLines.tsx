import { timestampMs } from '@bufbuild/protobuf/wkt';
import { Item_Kind, Member_Via } from '@clipboard/proto-gen';
import type { ActivityEntry } from '@clipboard/protocol';
import type { ReactNode } from 'react';
import type { ClipboardState, ItemState } from '../../client/types';
import { t, type TextKey } from '../../i18n';
import { Rich } from '../../i18n/Rich';
import { unknownDevice } from '../deviceInfo';
import { formatTime } from '../format';

/*
 * The activity log's lines in words (docs/transfer-protocol.md, "Activity
 * log"), as the mockup words them. The owner's log is about everyone in
 * the clipboard; a member's only about itself and the owner. Names come
 * from the members (and those let in who have gone since), file names
 * from the decrypted headers: shown in this tab only.
 */

export interface Line {
  key: string;
  atMs: number;
  text: ReactNode;
}

/** The wording for each kind of item: `log.youSent_file`, "You sent a file". */
const KINDS = {
  [Item_Kind.UNKNOWN]: 'item',
  [Item_Kind.FILE]: 'file',
  [Item_Kind.IMAGE]: 'image',
  [Item_Kind.TEXT]: 'text',
  [Item_Kind.SECRET]: 'secret',
} as const satisfies Record<Item_Kind, string>;

/** An item in a line: its file name, else what it is ("text", "a secret"). */
function itemIn(item: ItemState | undefined) {
  const kind = item?.item.kind ?? Item_Kind.UNKNOWN;
  const what =
    kind === Item_Kind.FILE || kind === Item_Kind.IMAGE
      ? item?.header?.fileName
      : undefined;
  return what === undefined
    ? { kind: KINDS[kind], what: null }
    : { kind: 'name' as const, what };
}

function ownerLine(s: ClipboardState, e: ActivityEntry): ReactNode {
  const member = s.members.find((v) => v.member.id === e.memberId)?.member;
  const name =
    member?.info?.name ??
    s.departed?.find((d) => d.memberId === e.memberId)?.name;
  const who = name ? <b>{name}</b> : unknownDevice();
  const item = s.items.find((i) => i.item.id === e.itemId);
  const { kind, what } = itemIn(item);
  const say = (text: TextKey) => <Rich text={text} names={{ who, what }} />;
  switch (e.kind) {
    case 'asked-to-join':
      if (member?.via === Member_Via.ACCOUNT) {
        return say('log.askedAsOwnDevice');
      }
      return say('log.askedWithCode');
    case 'joined':
      return say('log.joinedWithCode');
    case 'joined-on-its-own':
      return say('log.joinedOnItsOwn');
    case 'accepted-invite':
      return say('log.acceptedInvite');
    case 'declined':
      return say('log.declinedInvite');
    case 'rejected':
      return say('log.wasRejected');
    case 'cancelled':
      if (member?.via === Member_Via.INVITE) {
        return say('log.inviteCancelled');
      }
      return say('log.stoppedAsking');
    case 'left':
      return say('log.left');
    case 'removed':
      return say('log.youRemoved');
    case 'sent':
      return say(
        e.memberId === undefined ? `log.youAdded_${kind}` : `log.sent_${kind}`,
      );
    case 'downloaded':
      return say(
        e.memberId === undefined
          ? `log.youDownloaded_${kind}`
          : `log.downloaded_${kind}`,
      );
    case 'deleted':
      return say(
        e.memberId === undefined
          ? `log.youDeleted_${kind}`
          : `log.theirsDeleted_${kind}`,
      );
    case 'new-code':
      return t('log.newCode');
    case 'closed':
      return t('log.closed');
  }
}

function memberLine(s: ClipboardState, e: ActivityEntry): ReactNode {
  const owner = <b>{s.clipboard.owner?.info?.name ?? t('card.theOwner')}</b>;
  const { kind, what } = itemIn(s.items.find((i) => i.item.id === e.itemId));
  const say = (text: TextKey) => (
    <Rich text={text} names={{ who: owner, what }} />
  );
  const via = s.members.find((m) => m.member.id === e.memberId)?.member.via;
  switch (e.kind) {
    case 'asked-to-join':
      return via === Member_Via.ACCOUNT
        ? t('log.youAskedAsOwnDevice')
        : t('log.youAskedWithCode');
    case 'joined':
      return say('log.letYouIn');
    case 'joined-on-its-own':
      return t('log.youJoined');
    case 'accepted-invite':
      return say('log.youAccepted');
    case 'declined':
      return t('log.youDeclined');
    case 'rejected':
      return say('log.rejectedYou');
    case 'cancelled':
      return t('log.requestCancelled');
    case 'left':
      return t('log.youLeft');
    case 'removed':
      return say('log.removedYou');
    case 'sent':
      return say(
        e.memberId === undefined ? `log.sent_${kind}` : `log.youSent_${kind}`,
      );
    case 'downloaded':
      return say(
        e.memberId === undefined
          ? `log.downloaded_${kind}`
          : `log.youDownloaded_${kind}`,
      );
    case 'deleted':
      return say(
        e.memberId === undefined
          ? `log.deleted_${kind}`
          : `log.yoursDeleted_${kind}`,
      );
    case 'new-code':
      return t('log.clipboardNewCode');
    case 'closed':
      return t('log.closed');
  }
}

/**
 * The log's lines, newest first. The owner's ends with the clipboard
 * starting: on the line of what was added as it started (same minute), as
 * the mockup has it, or on a line of its own.
 */
export function linesOf(s: ClipboardState): Line[] {
  const owner = s.role === 'owner';
  const lines: Line[] = s.log.map((e, i) => ({
    key: String(i),
    atMs: e.atMs,
    text: owner ? ownerLine(s, e) : memberLine(s, e),
  }));
  const created = s.clipboard.createdAt;
  if (owner && created !== undefined) {
    const startMs = timestampMs(created);
    const first = s.log[0];
    const together =
      first?.kind === 'sent' &&
      first.memberId === undefined &&
      formatTime(first.atMs) === formatTime(startMs);
    if (together) {
      lines[0] = {
        ...lines[0]!,
        text: <Rich text="log.andStarted" names={{ line: lines[0]!.text }} />,
      };
    } else {
      lines.unshift({
        key: 'started',
        atMs: startMs,
        text: t('log.started'),
      });
    }
  }
  return lines.reverse();
}
