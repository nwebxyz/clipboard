// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import {
  DeviceInfo_Client,
  DeviceInfo_Os,
  DeviceInfo_Type,
  Item_Kind,
  Member_Status,
  Member_Via,
} from '@clipboard/proto-gen';
import type { ActivityEntry } from '@clipboard/protocol';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import type { ClipboardState } from '../../client/types';
import {
  itemState,
  memberClipboard,
  memberView,
  ownerClipboard,
} from '../testing/fixtures';
import { ActivityLog } from './ActivityLog';

/** Names and file names anyone may choose, which look like markup or places. */
const ODD_NAMES = ['<b>x</b>', '<what/>', '{{count}}', '$t(header.home)', '&'];

afterEach(cleanup);

/** A time today, in this machine's time zone, as epoch milliseconds. */
const at = (h: number, m: number) => new Date(2026, 11, 13, h, m).getTime();

/** The log's lines as text, without their times, newest first. */
function lines(state: ClipboardState): string[] {
  const { container } = render(<ActivityLog state={state} />);
  return [...container.querySelectorAll('.log li')].map(
    (li) => li.querySelector('span')?.textContent ?? '',
  );
}

const e = (
  kind: ActivityEntry['kind'],
  memberId?: string,
  itemId?: string,
  atMs = at(10, 50),
): ActivityEntry => ({
  atMs,
  kind,
  ...(memberId === undefined ? {} : { memberId }),
  ...(itemId === undefined ? {} : { itemId }),
});

describe('the owner’s log', () => {
  const members = [
    memberView({ member: { via: Member_Via.INVITE } }),
    memberView({
      member: {
        id: 'member-lychee',
        info: { name: 'Lychee' },
        via: Member_Via.CODE,
        status: Member_Status.REJECTED,
      },
    }),
    memberView({
      member: {
        id: 'member-home',
        info: {
          name: 'Home PC',
          type: DeviceInfo_Type.DESKTOP,
          os: DeviceInfo_Os.WINDOWS,
          client: DeviceInfo_Client.EDGE,
        },
        via: Member_Via.ACCOUNT,
        status: Member_Status.PENDING,
      },
    }),
    memberView({
      member: {
        id: 'member-plum',
        info: { name: 'Plum' },
        via: Member_Via.INVITE,
        status: Member_Status.DECLINED,
      },
    }),
  ];
  const items = [
    itemState({ mine: true }),
    itemState({
      item: { id: 'item-notes', memberId: 'member-kiwi' },
      header: { fileName: 'meeting-notes.txt' },
    }),
    itemState({
      item: { id: 'item-text', memberId: 'member-kiwi', kind: Item_Kind.TEXT },
      header: { fileName: undefined, textPreview: 'hi', textLength: 2 },
    }),
    itemState({
      item: {
        id: 'item-secret',
        memberId: 'member-kiwi',
        kind: Item_Kind.SECRET,
      },
      header: { fileName: undefined },
    }),
  ];
  const owner = (log: ActivityEntry[]) =>
    ownerClipboard({
      clipboard: { createdAt: timestampFromMs(at(10, 0)) },
      members,
      items,
      log,
      departed: [{ memberId: 'member-fig', name: 'Fig' }],
    });

  test('each kind of line, in words', () => {
    const log = [
      e('asked-to-join', 'member-home'),
      e('joined', 'member-lychee'),
      e('declined', 'member-plum'),
      e('rejected', 'member-lychee'),
      e('cancelled', 'member-lychee'),
      e('cancelled', 'member-kiwi'),
      e('left', 'member-kiwi'),
      e('removed', 'member-fig'),
      e('sent', 'member-kiwi', 'item-text'),
      e('sent', 'member-kiwi', 'item-secret'),
      e('downloaded', 'member-kiwi', 'item-report'),
      e('downloaded', undefined, 'item-notes'),
      e('downloaded', undefined, 'item-secret'),
      e('deleted', undefined, 'item-report'),
      e('deleted', 'member-kiwi', 'item-notes'),
      e('new-code'),
      e('closed'),
    ];
    expect(lines(owner(log))).toEqual([
      'The clipboard closed',
      'You made a new code',
      "Kiwi's meeting-notes.txt was deleted",
      'You deleted quarterly-report.pdf',
      'You downloaded a secret',
      'You downloaded meeting-notes.txt',
      'Kiwi downloaded quarterly-report.pdf',
      'Kiwi sent a secret',
      'Kiwi sent text',
      'You removed Fig',
      'Kiwi left',
      'The invite to Kiwi was cancelled',
      'Lychee stopped asking to join',
      'Lychee was rejected',
      'Plum declined your invite',
      'Lychee joined with the code',
      'Home PC asked to join as one of your devices',
      'Clipboard started',
    ]);
  });

  test('names stand out; who and what it no longer knows, in general words', () => {
    const { container } = render(
      <ActivityLog
        state={owner([
          e('left', 'member-gone'),
          e('sent', 'member-kiwi', 'item-gone'),
        ])}
      />,
    );
    const texts = [...container.querySelectorAll('.log li span')].map(
      (s) => s.textContent,
    );
    expect(texts).toEqual([
      'Kiwi sent an item',
      'A device left',
      'Clipboard started',
    ]);
    expect(container.querySelector('.log li b')).toHaveTextContent('Kiwi');
  });

  test('a start line of its own when nothing was added as it started', () => {
    const { container } = render(<ActivityLog state={owner([])} />);
    const only = container.querySelector('.log li')!;
    expect(only.querySelector('time')).toHaveTextContent('10:00');
    expect(only).toHaveTextContent('Clipboard started');
  });
});

describe('a member’s log', () => {
  const member = (log: ActivityEntry[]) =>
    memberClipboard({
      log,
      items: [
        itemState({ item: { clipboardId: 'clipboard-r8f2zd' } }),
        itemState({
          mine: true,
          item: {
            id: 'item-mine',
            memberId: 'member-mango',
            kind: Item_Kind.TEXT,
          },
          header: { fileName: undefined, textPreview: 'hi', textLength: 2 },
        }),
        itemState({
          mine: true,
          item: { id: 'item-pass', memberId: 'member-mango' },
          header: { fileName: 'boarding-pass.pdf' },
        }),
      ],
    });

  test('what involves it, in the mockup’s words', () => {
    const log = [
      e('asked-to-join', 'member-mango'),
      e('joined', 'member-mango'),
      e('downloaded', 'member-mango', 'item-report'),
      e('sent', 'member-mango', 'item-mine'),
      e('sent', 'member-mango', 'item-pass'),
      e('downloaded', undefined, 'item-pass'),
      e('sent', undefined, 'item-report'),
      e('deleted', undefined, 'item-report'),
      e('deleted', 'member-mango', 'item-pass'),
      e('joined-on-its-own', 'member-mango'),
      e('accepted-invite', 'member-mango'),
      e('declined', 'member-mango'),
      e('rejected', 'member-mango'),
      e('cancelled', 'member-mango'),
      e('left', 'member-mango'),
      e('removed', 'member-mango'),
    ];
    expect(lines(member(log))).toEqual([
      'Papaya removed you',
      'You left',
      'Your request was cancelled',
      'Papaya rejected your request',
      'You declined the invite',
      "You accepted Papaya's invite",
      'You joined on your own',
      'Your boarding-pass.pdf was deleted',
      'Papaya deleted quarterly-report.pdf',
      'Papaya sent quarterly-report.pdf',
      'Papaya downloaded boarding-pass.pdf',
      'You sent boarding-pass.pdf to Papaya',
      'You sent text to Papaya',
      'You downloaded quarterly-report.pdf',
      'Papaya let you in',
      'You asked to join with the code',
    ]);
  });

  test('its own wording under the heading, and no start line', () => {
    const { container } = render(<ActivityLog state={member([])} />);
    expect(container).toHaveTextContent(
      'Only what involves you. Kept on this device, cleared when the clipboard closes.',
    );
    expect(container.querySelectorAll('.log li')).toHaveLength(0);
  });
});

describe('a name that looks like markup or a place shows as it is', () => {
  test.each(ODD_NAMES)('%s', (odd) => {
    const state = ownerClipboard({
      members: [memberView({ member: { info: { name: odd } } })],
      items: [itemState({ header: { fileName: odd } })],
      log: [e('sent', memberView().member.id, itemState().item.id)],
    });
    expect(lines(state)).toContain(`${odd} sent ${odd}`);
  });
});

describe('an item without a name is worded by its kind', () => {
  const said = (kind: Item_Kind, role: 'owner' | 'member', by?: string) => {
    const items = [itemState({ item: { kind }, header: null })];
    const log = [e('deleted', by, itemState().item.id)];
    const members = [memberView()];
    return lines(
      role === 'owner'
        ? ownerClipboard({ members, items, log })
        : memberClipboard({ members, items, log }),
    )[0];
  };
  const member = memberView().member;

  test('deleted from the owner’s clipboard', () => {
    const name = member.info?.name;
    expect(said(Item_Kind.SECRET, 'owner', member.id)).toBe(
      `${name}'s secret was deleted`,
    );
    expect(said(Item_Kind.FILE, 'owner')).toBe('You deleted a file');
  });

  test('a member’s own, deleted by the owner', () => {
    expect(said(Item_Kind.SECRET, 'member', member.id)).toBe(
      'Your secret was deleted',
    );
    expect(said(Item_Kind.IMAGE, 'member', member.id)).toBe(
      'Your image was deleted',
    );
  });
});
