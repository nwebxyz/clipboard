// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import {
  DeviceInfo_Client,
  DeviceInfo_Os,
  DeviceInfo_Type,
  Item_Kind,
  Item_State,
  Member_Status,
  Member_Via,
} from '@clipboard/proto-gen';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { ApproveError } from '../../../client/types.js';
import type { ItemState, MemberView } from '../../../client/types.js';
import {
  itemState,
  memberView,
  type MemberViewOverrides,
  OWNER_CLIPBOARD_ID,
  ownerClipboard,
} from '../../testing/fixtures.js';
import { renderCards, rowOf } from '../../testing/renderCards.js';
import { rateLimited } from '../../testing/renderStart.js';

const BUSY = 'Too busy right now. Try again in a moment.';

afterEach(cleanup);

/** A time today, in this machine's time zone, as epoch milliseconds. */
const at = (h: number, m: number) => new Date(2026, 11, 13, h, m).getTime();

const lychee = (o: Omit<MemberViewOverrides, 'member'> = {}) =>
  memberView({
    member: {
      id: 'member-lychee',
      deviceId: 'device-lychee',
      info: {
        name: 'Lychee',
        type: DeviceInfo_Type.MOBILE,
        os: DeviceInfo_Os.ANDROID,
        client: DeviceInfo_Client.CHROME,
      },
      status: Member_Status.PENDING,
      createdAt: timestampFromMs(at(10, 44)),
    },
    checkCode: '9HXW',
    ...o,
  });

const homePc = ({ member, ...o }: MemberViewOverrides = {}) =>
  memberView({
    member: {
      id: 'member-home',
      deviceId: 'device-home',
      info: {
        name: 'Home PC',
        type: DeviceInfo_Type.DESKTOP,
        os: DeviceInfo_Os.WINDOWS,
        client: DeviceInfo_Client.EDGE,
      },
      via: Member_Via.ACCOUNT,
      status: Member_Status.PENDING,
      ...member,
    },
    newDevice: true,
    checkCode: 'M3TV',
    ...o,
  });

const owner = (members: MemberView[], more = {}) =>
  renderCards([ownerClipboard({ members, ...more })]);

/** The `.check` code in a row. */
const codeIn = (row: HTMLElement) => row.querySelector('.check');

describe('join requests', () => {
  test('"Lychee asks to join · check code 9HXW" with Reject and Approve', async () => {
    const { engine, user } = owner([lychee()]);
    const row = rowOf('Lychee asks to join');
    expect(row).toHaveClass('member', 'asking');
    expect(row.querySelector('.dn')).toHaveTextContent(
      'Lychee asks to join · check code 9HXW',
    );
    expect(row.querySelector('.dm')).toHaveTextContent(
      'Android · Chrome · with the code · 10:44',
    );
    await user.click(within(row).getByRole('button', { name: 'Approve' }));
    expect(engine.approve).toHaveBeenCalledWith(
      OWNER_CLIPBOARD_ID,
      'member-lychee',
    );
    await user.click(within(row).getByRole('button', { name: 'Reject' }));
    expect(engine.reject).toHaveBeenCalledWith(
      OWNER_CLIPBOARD_ID,
      'member-lychee',
    );
  });

  test('the code, in normal weight, says the other screen shows the same code', () => {
    owner([lychee()]);
    const code = codeIn(rowOf('Lychee asks to join'))!;
    expect(code).toHaveTextContent('check code 9HXW');
    expect(code.querySelector('.sid')).toHaveTextContent('9HXW');
    expect(code.closest('.check-big')).toBeNull();
    expect(code).toHaveAttribute('tabindex', '0');
    const tip =
      "The member's screen shows the same code. If it's different, reject: someone may be in between.";
    expect(code).toHaveAttribute('data-tip', tip);
    expect(code).toHaveAccessibleDescription(tip);
  });

  test('before its code is there, Approve waits', () => {
    owner([lychee({ checkCode: undefined })]);
    const row = rowOf('Lychee asks to join');
    expect(codeIn(row)).toBeNull();
    expect(within(row).getByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(within(row).getByRole('button', { name: 'Reject' })).toBeEnabled();
  });

  test('rate limited, the row says busy and Approve stays usable', async () => {
    const { engine, user } = owner([lychee()]);
    engine.approve.mockRejectedValueOnce(rateLimited());
    const row = rowOf('Lychee asks to join');
    const approve = within(row).getByRole('button', { name: 'Approve' });
    await user.click(approve);
    expect(await within(row).findByText(BUSY)).toBeInTheDocument();
    expect(approve).toBeEnabled();
  });

  test('a refused approval says why', async () => {
    const { engine, user } = owner([lychee()]);
    engine.approve.mockRejectedValueOnce(new ApproveError('key-mismatch'));
    const row = rowOf('Lychee asks to join');
    await user.click(within(row).getByRole('button', { name: 'Approve' }));
    expect(
      await within(row).findByText(
        "The device's key doesn't match the one it committed to.",
      ),
    ).toBeInTheDocument();
  });

  test('a key that doesn’t match shows a warning and no Approve', () => {
    owner([lychee({ checkCode: undefined, warning: 'key-mismatch' })]);
    const row = rowOf('Lychee asks to join');
    expect(row).toHaveTextContent(
      "Its key doesn't match the one it committed to: someone may be in between.",
    );
    expect(within(row).queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(within(row).getByRole('button', { name: 'Reject' })).toBeEnabled();
  });
});

describe('invites', () => {
  test('an invite not answered yet: "Invited: Kiwi" with Cancel', async () => {
    const { engine, user } = owner([
      memberView({
        member: { via: Member_Via.INVITE, status: Member_Status.INVITED },
      }),
    ]);
    const row = rowOf('Invited: Kiwi');
    expect(row.querySelector('.dn')).toHaveTextContent(/^Invited: Kiwi$/);
    expect(row.querySelector('.dm')).toHaveTextContent(
      'Windows · Chrome · this network',
    );
    await user.click(within(row).getByRole('button', { name: 'Cancel' }));
    expect(engine.cancelInvite).toHaveBeenCalledWith(
      OWNER_CLIPBOARD_ID,
      'member-kiwi',
    );
  });

  test('once its key is in: "Invited: Kiwi · check code K7Q2"', () => {
    owner([
      memberView({
        member: { via: Member_Via.INVITE, status: Member_Status.PENDING },
        checkCode: 'K7Q2',
      }),
    ]);
    const row = rowOf('Invited: Kiwi');
    expect(row.querySelector('.dn')).toHaveTextContent(
      'Invited: Kiwi · check code K7Q2',
    );
    expect(within(row).getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  test('"Kiwi accepted · check code K7Q2" with Let in, and Remove', async () => {
    const { engine, user } = owner([
      memberView({
        member: { via: Member_Via.INVITE },
        awaitingLetIn: true,
        checkCode: 'K7Q2',
      }),
    ]);
    const row = rowOf('Kiwi accepted');
    expect(row).toHaveClass('asking');
    expect(row.querySelector('.dn')).toHaveTextContent(
      'Kiwi accepted · check code K7Q2',
    );
    expect(codeIn(row)).toHaveAccessibleDescription(
      "The member's screen shows the same code. If it's different, remove it: someone may be in between.",
    );
    await user.click(within(row).getByRole('button', { name: 'Let in' }));
    expect(engine.letIn).toHaveBeenCalledWith(
      OWNER_CLIPBOARD_ID,
      'member-kiwi',
    );
    await user.click(within(row).getByRole('button', { name: 'Remove' }));
    expect(engine.removeMember).toHaveBeenCalledWith(
      OWNER_CLIPBOARD_ID,
      'member-kiwi',
    );
  });

  test('rate limited, Let in says busy and stays usable', async () => {
    const { engine, user } = owner([
      memberView({ awaitingLetIn: true, checkCode: 'K7Q2' }),
    ]);
    engine.letIn.mockRejectedValueOnce(rateLimited());
    const row = rowOf('Kiwi accepted');
    const letIn = within(row).getByRole('button', { name: 'Let in' });
    await user.click(letIn);
    expect(await within(row).findByText(BUSY)).toBeInTheDocument();
    expect(letIn).toBeEnabled();
  });
});

describe('a new own device', () => {
  test('"New device: Home PC" with Trust & accept and Reject', async () => {
    const { engine, user } = owner([homePc()]);
    const row = rowOf('New device: Home PC');
    expect(row.querySelector('.dn')).toHaveTextContent(
      'New device: Home PC · check code M3TV',
    );
    expect(row.querySelector('.dm')).toHaveTextContent(
      'Windows · Edge · my device, not trusted yet',
    );
    expect(codeIn(row)).toHaveAccessibleDescription(
      "Your new device shows the same code. If it's different, reject: someone may be in between.",
    );
    await user.click(within(row).getByRole('button', { name: 'Reject' }));
    expect(engine.reject).toHaveBeenCalledWith(
      OWNER_CLIPBOARD_ID,
      'member-home',
    );
  });

  test('Trust & accept asks first, in the mockup’s words; Trust trusts and accepts', async () => {
    const { engine, user } = owner([homePc()]);
    await user.click(
      within(rowOf('New device: Home PC')).getByRole('button', {
        name: 'Trust & accept',
      }),
    );
    const dialog = await screen.findByRole('dialog', {
      name: 'Trust this device?',
    });
    expect(dialog).toHaveTextContent(
      'Home PC · Windows · Edge is signed in to your account. Check that it shows the code M3TV. Once trusted, it joins your clipboards on its own.',
    );
    expect(within(dialog).getByText('Home PC · Windows · Edge').tagName).toBe(
      'B',
    );
    expect(within(dialog).getByText('M3TV')).toHaveClass('sid');
    expect(engine.trustAndAccept).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Trust' }));
    expect(engine.trustAndAccept).toHaveBeenCalledWith(
      OWNER_CLIPBOARD_ID,
      'member-home',
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('Cancel in the pop-up trusts nothing', async () => {
    const { engine, user } = owner([homePc()]);
    await user.click(screen.getByRole('button', { name: 'Trust & accept' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(engine.trustAndAccept).not.toHaveBeenCalled();
  });

  test('rate limited, the pop-up says busy and stays open', async () => {
    const { engine, user } = owner([homePc()]);
    engine.trustAndAccept.mockRejectedValueOnce(rateLimited());
    await user.click(screen.getByRole('button', { name: 'Trust & accept' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Trust' }));
    expect(await within(dialog).findByText(BUSY)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Trust' })).toBeEnabled();
  });

  test('the pop-up closes when the request goes away while it’s open', async () => {
    const { engine, user } = owner([homePc()]);
    await user.click(screen.getByRole('button', { name: 'Trust & accept' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    act(() =>
      engine.set({
        clipboards: [
          ownerClipboard({
            members: [
              homePc({
                newDevice: false,
                checkCode: undefined,
                member: { status: Member_Status.CANCELLED },
              }),
            ],
          }),
        ],
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(engine.trustAndAccept).not.toHaveBeenCalled();
  });

  test('a known device whose key changed shows the warning', () => {
    owner([homePc({ warning: 'key-changed' })]);
    expect(rowOf('New device: Home PC')).toHaveTextContent(
      "Home PC's key has changed",
    );
  });

  test('a joined own device keeps its code, in normal weight', () => {
    owner([
      memberView({
        member: {
          id: 'member-sam',
          info: {
            name: "Sam's iPhone",
            type: DeviceInfo_Type.MOBILE,
            os: DeviceInfo_Os.IOS,
            client: DeviceInfo_Client.APP,
          },
          via: Member_Via.ACCOUNT,
          joinedAt: timestampFromMs(at(10, 41)),
        },
        checkCode: 'K7Q2',
      }),
    ]);
    const row = rowOf("Sam's iPhone");
    expect(row.querySelector('.dn')).toHaveTextContent(
      "Sam's iPhone · check code K7Q2",
    );
    expect(row.querySelector('.dm')).toHaveTextContent(
      'iOS · app · my device · joined on its own 10:41',
    );
    const code = codeIn(row)!;
    expect(code).toHaveClass('check');
    expect(code.closest('.check-big')).toBeNull();
    expect(code.querySelector('b')).toBeNull();
  });
});

describe('joined members', () => {
  const notes = () =>
    itemState({
      item: { id: 'item-notes', memberId: 'member-kiwi', kind: Item_Kind.FILE },
      header: { fileName: 'meeting-notes.txt', mimeType: 'text/plain' },
    });

  test('a row per member, with what it sent, "Sent you N" and Remove', async () => {
    const { engine, user } = owner(
      [
        memberView({
          member: {
            via: Member_Via.INVITE,
            joinedAt: timestampFromMs(at(10, 40)),
          },
        }),
      ],
      {
        items: [
          notes(),
          itemState({
            item: {
              id: 'item-wifi',
              memberId: 'member-kiwi',
              kind: Item_Kind.TEXT,
            },
            header: { fileName: undefined, textPreview: 'wifi', textLength: 4 },
          }),
        ],
      },
    );
    const row = rowOf('Kiwi');
    expect(row.tagName).toBe('DETAILS');
    expect(row).toHaveAttribute('open');
    expect(row.querySelector('.dm')).toHaveTextContent(
      'Windows · Chrome · this network · joined 10:40',
    );
    expect(within(row).getByText('Sent you 2')).toHaveClass('chip');
    const sent = row.querySelector('.ritems')!;
    expect(sent.querySelectorAll('li')).toHaveLength(2);
    expect(sent).toHaveTextContent('meeting-notes.txt');
    await user.click(within(row).getByRole('button', { name: 'Remove' }));
    expect(engine.removeMember).toHaveBeenCalledWith(
      OWNER_CLIPBOARD_ID,
      'member-kiwi',
    );
    // Remove sits in the row's summary, but doesn't fold it.
    expect(row).toHaveAttribute('open');
  });

  test('an upload on its way: "Sending 1"', () => {
    owner([memberView()], {
      items: [
        itemState({
          item: {
            memberId: 'member-kiwi',
            state: Item_State.UPLOADING,
            uploadedSize: 1_000_000n,
          },
        }),
      ],
    });
    expect(within(rowOf('Kiwi')).getByText('Sending 1')).toHaveClass('chip');
  });

  test('a member the tab never let in has a warning and only Remove', () => {
    owner([memberView({ warning: 'not-approved' })]);
    const row = rowOf('Kiwi');
    expect(row).toHaveTextContent(
      "Shown as joined, but you didn't let it in: it gets nothing.",
    );
    expect(within(row).getByRole('button', { name: 'Remove' })).toBeEnabled();
    expect(within(row).queryByRole('button', { name: 'Let in' })).toBeNull();
  });

  test('a member that left keeps what it sent, by name', () => {
    owner([], {
      items: [notes()],
      departed: [{ memberId: 'member-kiwi', name: 'Kiwi' }],
    });
    const row = rowOf('Kiwi');
    expect(row).toHaveTextContent('Not in this clipboard any more');
    expect(row).toHaveTextContent('meeting-notes.txt');
    expect(within(row).queryByRole('button', { name: 'Remove' })).toBeNull();
  });

  test('a member let in that left with its entry still listed keeps what it sent', () => {
    owner([memberView({ member: { status: Member_Status.LEFT } })], {
      items: [notes()],
    });
    const row = rowOf('Kiwi');
    expect(row).toHaveTextContent('Not in this clipboard any more');
    expect(row).toHaveTextContent('meeting-notes.txt');
  });

  test('one whose entry has no name is "A device", as elsewhere on the card', () => {
    owner(
      [
        memberView({
          member: {
            status: Member_Status.LEFT,
            info: { name: '', type: DeviceInfo_Type.DESKTOP },
          },
        }),
      ],
      { items: [notes()] },
    );
    const row = rowOf('A device');
    expect(row.querySelector('.dn')).toHaveTextContent(/^A device$/);
    expect(row).toHaveTextContent('meeting-notes.txt');
  });

  /** Kiwi's item as the engine has it from a member it never let in: unread. */
  const unread = (): ItemState => ({ ...notes(), readable: false });

  test('a member never let in that sent something, then left: no row', () => {
    const { engine } = owner([memberView({ warning: 'not-approved' })], {
      items: [unread()],
    });
    expect(screen.queryByText('meeting-notes.txt')).toBeNull();
    act(() =>
      engine.set({
        clipboards: [
          ownerClipboard({
            members: [memberView({ member: { status: Member_Status.LEFT } })],
            items: [unread()],
          }),
        ],
      }),
    );
    expect(document.querySelectorAll('.mlist .member')).toHaveLength(0);
    expect(screen.queryByText('meeting-notes.txt')).toBeNull();
    expect(screen.queryByText(/^Sent you/)).toBeNull();
  });

  test('a member with a key warning the owner removed: no row', async () => {
    const { engine, user } = owner([memberView({ warning: 'key-mismatch' })], {
      items: [unread()],
    });
    await user.click(
      within(rowOf('Kiwi')).getByRole('button', { name: 'Remove' }),
    );
    expect(engine.removeMember).toHaveBeenCalled();
    act(() =>
      engine.set({
        clipboards: [
          ownerClipboard({
            members: [
              memberView({ member: { status: Member_Status.REMOVED } }),
            ],
            items: [unread()],
          }),
        ],
      }),
    );
    expect(document.querySelectorAll('.mlist .member')).toHaveLength(0);
    expect(screen.queryByText('meeting-notes.txt')).toBeNull();
  });

  test('items from a member the clipboard never listed: no row', () => {
    owner([], { items: [notes()] });
    expect(document.querySelectorAll('.mlist .member')).toHaveLength(0);
  });

  test('ended entries with nothing sent have no row', () => {
    owner([
      memberView({ member: { status: Member_Status.LEFT } }),
      memberView({
        member: {
          id: 'member-plum',
          info: { name: 'Plum' },
          status: Member_Status.REJECTED,
        },
      }),
    ]);
    expect(document.querySelectorAll('.mlist .member')).toHaveLength(0);
  });
});
