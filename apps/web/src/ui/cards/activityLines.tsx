import { timestampMs } from '@bufbuild/protobuf/wkt';
import { Item_Kind, Member_Via } from '@clipboard/proto-gen';
import type { ActivityEntry } from '@clipboard/protocol';
import type { ReactNode } from 'react';
import type { ClipboardState, ItemState } from '../../client/types';
import { UNKNOWN_DEVICE } from '../deviceInfo';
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

const KIND_WORDS: Record<Item_Kind, string> = {
  [Item_Kind.UNKNOWN]: 'an item',
  [Item_Kind.FILE]: 'a file',
  [Item_Kind.IMAGE]: 'an image',
  [Item_Kind.TEXT]: 'text',
  [Item_Kind.SECRET]: 'a secret',
};

/** An item in a line: its file name, else what it is ("text", "a secret"). */
function itemWords(item: ItemState | undefined): string {
  if (item === undefined) {
    return 'an item';
  }
  const kind = item.item.kind;
  if (kind === Item_Kind.FILE || kind === Item_Kind.IMAGE) {
    return item.header?.fileName ?? KIND_WORDS[kind];
  }
  return KIND_WORDS[kind];
}

function ownerLine(s: ClipboardState, e: ActivityEntry): ReactNode {
  const member = s.members.find((v) => v.member.id === e.memberId)?.member;
  const name =
    member?.info?.name ??
    s.departed?.find((d) => d.memberId === e.memberId)?.name;
  const who = name ? <b>{name}</b> : UNKNOWN_DEVICE;
  const item = s.items.find((i) => i.item.id === e.itemId);
  const what = itemWords(item);
  switch (e.kind) {
    case 'asked-to-join':
      if (member?.via === Member_Via.ACCOUNT) {
        return <>{who} asked to join as one of your devices</>;
      }
      return <>{who} asked to join with the code</>;
    case 'joined':
      return <>{who} joined with the code</>;
    case 'joined-on-its-own':
      return <>{who} joined on its own</>;
    case 'accepted-invite':
      return <>{who} accepted your invite and joined</>;
    case 'declined':
      return <>{who} declined your invite</>;
    case 'rejected':
      return <>{who} was rejected</>;
    case 'cancelled':
      if (member?.via === Member_Via.INVITE) {
        return <>The invite to {who} was cancelled</>;
      }
      return <>{who} stopped asking to join</>;
    case 'left':
      return <>{who} left</>;
    case 'removed':
      return <>You removed {who}</>;
    case 'sent':
      return e.memberId === undefined ? (
        <>You added {what}</>
      ) : (
        <>
          {who} sent {what}
        </>
      );
    case 'downloaded':
      return e.memberId === undefined ? (
        <>You downloaded {what}</>
      ) : (
        <>
          {who} downloaded {what}
        </>
      );
    case 'deleted':
      return e.memberId === undefined ? (
        <>You deleted {what}</>
      ) : (
        <>
          {who}&apos;s {what} was deleted
        </>
      );
    case 'new-code':
      return 'You made a new code';
    case 'closed':
      return 'The clipboard closed';
  }
}

function memberLine(s: ClipboardState, e: ActivityEntry): ReactNode {
  const owner = <b>{s.clipboard.owner?.info?.name ?? 'The owner'}</b>;
  const what = itemWords(s.items.find((i) => i.item.id === e.itemId));
  const via = s.members.find((m) => m.member.id === e.memberId)?.member.via;
  switch (e.kind) {
    case 'asked-to-join':
      return via === Member_Via.ACCOUNT
        ? 'You asked to join as one of your devices'
        : 'You asked to join with the code';
    case 'joined':
      return <>{owner} let you in</>;
    case 'joined-on-its-own':
      return 'You joined on your own';
    case 'accepted-invite':
      return <>You accepted {owner}&apos;s invite</>;
    case 'declined':
      return 'You declined the invite';
    case 'rejected':
      return <>{owner} rejected your request</>;
    case 'cancelled':
      return 'Your request was cancelled';
    case 'left':
      return 'You left';
    case 'removed':
      return <>{owner} removed you</>;
    case 'sent':
      return e.memberId === undefined ? (
        <>
          {owner} sent {what}
        </>
      ) : (
        <>
          You sent {what} to {owner}
        </>
      );
    case 'downloaded':
      return e.memberId === undefined ? (
        <>
          {owner} downloaded {what}
        </>
      ) : (
        `You downloaded ${what}`
      );
    case 'deleted':
      return e.memberId === undefined ? (
        <>
          {owner} deleted {what}
        </>
      ) : (
        `Your ${what} was deleted`
      );
    case 'new-code':
      return 'The clipboard has a new code';
    case 'closed':
      return 'The clipboard closed';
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
        text: <>{lines[0]!.text} · clipboard started</>,
      };
    } else {
      lines.unshift({
        key: 'started',
        atMs: startMs,
        text: 'Clipboard started',
      });
    }
  }
  return lines.reverse();
}
