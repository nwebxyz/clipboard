// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import {
  Clipboard_State,
  Clipboard_Viewer,
  DeviceInfo_Client,
  DeviceInfo_Os,
  DeviceInfo_Type,
  DeviceInfoSchema,
  DeviceSchema,
  Item_Kind,
  Item_State,
  Member_Status,
  Member_Via,
  MemberState,
  Tier,
} from '@clipboard/proto-gen';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ItemState } from '../../client/types';
import {
  ACCOUNT_CLIPBOARD_ID,
  accountClipboard,
  itemState,
  joinView,
  MEMBER_CLIPBOARD_ID,
  memberClipboard,
  OWNER_CLIPBOARD_ID,
  ownerClipboard,
  selfMember,
} from '../testing/fixtures';
import {
  cardOf,
  renderCards,
  setSystemClipboard,
} from '../testing/renderCards';
import { resetMedia, setPhone } from '../testing/media';
import { rateLimited } from '../testing/renderStart';

const BUSY = 'Too busy right now. Try again in a moment.';
const SAM = { id: 'user-sam', name: 'Sam', tier: Tier.FREE };

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetMedia();
  Reflect.deleteProperty(navigator, 'clipboard');
});

/** A time today, in this machine's time zone, as epoch milliseconds. */
const at = (h: number, m: number) => new Date(2026, 11, 13, h, m).getTime();
const mb = (n: number) => BigInt(Math.round(n * 1024 * 1024));

/** What Papaya sent: a file, a secret, and one still uploading. */
const fromPapaya = (): ItemState[] => [
  itemState({ item: { clipboardId: MEMBER_CLIPBOARD_ID } }),
  itemState({
    item: {
      id: 'item-secret',
      clipboardId: MEMBER_CLIPBOARD_ID,
      kind: Item_Kind.SECRET,
    },
    header: { fileName: undefined },
  }),
  itemState({
    item: {
      id: 'item-photos',
      clipboardId: MEMBER_CLIPBOARD_ID,
      kind: Item_Kind.IMAGE,
      state: Item_State.UPLOADING,
      size: mb(148),
      // 64%, rounded up so the percentage isn't 63.99.
      uploadedSize: (mb(148) * 64n + 99n) / 100n,
    },
    header: { fileName: 'holiday-photos.zip', contentSize: mb(148) },
    readable: false,
  }),
];

/** What this device sent Papaya: a text and a file, both uploaded. */
const toPapaya = (): ItemState[] => [
  itemState({
    mine: true,
    item: {
      id: 'item-wifi',
      clipboardId: MEMBER_CLIPBOARD_ID,
      kind: Item_Kind.TEXT,
      readyAt: timestampFromMs(at(10, 43)),
    },
    header: {
      fileName: undefined,
      textPreview: "Here's the wifi password for",
      textLength: 84,
    },
  }),
  itemState({
    mine: true,
    item: {
      id: 'item-pass',
      clipboardId: MEMBER_CLIPBOARD_ID,
      size: 220n * 1024n,
      readyAt: timestampFromMs(at(10, 52)),
    },
    header: { fileName: 'boarding-pass.pdf', contentSize: 220n * 1024n },
  }),
];

const member = (o: Parameters<typeof memberClipboard>[0] = {}) =>
  memberClipboard({ items: [...fromPapaya(), ...toPapaya()], ...o });

const card = () => cardOf(MEMBER_CLIPBOARD_ID);
const itemRow = (name: string) =>
  within(card()).getByText(name).closest<HTMLElement>('li')!;

/** Papaya, the owner device, in My devices. */
const papayaDevice = () =>
  create(DeviceSchema, {
    id: 'device-papaya',
    info: { name: 'Papaya', type: DeviceInfo_Type.MOBILE },
  });

/** This device joined Papaya's clipboard as one of the account's devices. */
const ownDevice = (o: Parameters<typeof memberClipboard>[0] = {}) =>
  member({
    clipboard: { onAccount: true },
    members: [selfMember({ via: Member_Via.ACCOUNT })],
    join: { phase: 'joined', checkCode: 'K7Q2', how: 'account' },
    ...o,
  });

describe('the member card', () => {
  test('"From Papaya": the heading, and the owner’s items with Download, Reveal and Copy', async () => {
    const { engine, user } = renderCards([member()]);
    const c = card();
    expect(c).toHaveAttribute('open');
    expect(
      within(c).getByRole('heading', { name: 'From Papaya · iOS · Safari' }),
    ).toBeInTheDocument();
    expect(c.querySelector('summary .sub')).toHaveTextContent(
      'Clipboard R8F-2ZD · joined with the code',
    );
    expect(c.querySelector('.sum-end .chip')).toHaveTextContent('Open');
    expect(
      within(c).getByRole('heading', { name: 'From Papaya' }),
    ).toBeInTheDocument();
    expect(
      within(c).getByText(
        'Decrypted on this device. Nothing opens automatically.',
      ),
    ).toBeInTheDocument();
    expect(within(c).getByText('3 items')).toHaveClass('chip');

    await user.click(
      within(itemRow('quarterly-report.pdf')).getByRole('button', {
        name: 'Download',
      }),
    );
    expect(engine.download).toHaveBeenCalledWith('item-report', {
      kind: 'memory',
    });

    engine.revealSecret.mockResolvedValue('hunter2');
    const writeText = vi.fn(async () => {});
    setSystemClipboard({ writeText });
    const secret = itemRow('Secret');
    await user.click(within(secret).getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('hunter2'));
    expect(secret).not.toHaveTextContent('hunter2');
    await user.click(within(secret).getByRole('button', { name: 'Reveal' }));
    expect(engine.revealSecret).toHaveBeenCalledWith('item-secret');
    expect(await within(secret).findByText('hunter2')).toBeInTheDocument();
    await user.click(within(secret).getByRole('button', { name: 'Hide' }));
    expect(document.body).not.toHaveTextContent('hunter2');

    const photos = itemRow('holiday-photos.zip');
    expect(photos.querySelector('.info')).toHaveTextContent(
      '148 MB · Papaya is still uploading (64%)',
    );
    expect(within(photos).queryByRole('button')).toBeNull();
  });

  test('"Sent to Papaya" with Send something back, what this device sent, Activity and Leave clipboard', async () => {
    const pdf = new File(['%PDF'], 'notes.pdf', { type: 'application/pdf' });
    const { engine, user } = renderCards([member()]);
    const c = card();
    expect(c).toHaveAttribute('data-drop-clipboard', MEMBER_CLIPBOARD_ID);
    expect(
      within(c).getByRole('heading', { name: 'Sent to Papaya' }),
    ).toBeInTheDocument();
    expect(
      within(c).getByText(
        'Only Papaya sees what you send. Nobody else in this clipboard does.',
      ),
    ).toBeInTheDocument();
    expect(
      within(c).getByRole('heading', { name: 'Send something back' }),
    ).toBeInTheDocument();
    expect(within(c).getByText('Drop here, paste or choose')).toBeVisible();
    for (const title of ['Files', 'Paste clipboard', 'Text', 'Secret']) {
      expect(within(c).getByTitle(title)).toHaveClass('iconbtn');
    }
    await user.upload(within(c).getByLabelText('Add files'), [pdf]);
    expect(engine.addItems).toHaveBeenCalledWith(MEMBER_CLIPBOARD_ID, [
      { kind: 'file', file: pdf },
    ]);
    expect(engine.startClipboard).not.toHaveBeenCalled();

    // What this device sent: "You", when it was sent, and Delete.
    const wifi = itemRow('"Here\'s the wifi password for…"');
    expect(wifi.querySelector('.info')).toHaveTextContent(
      'Text · 84 characters · 10:43',
    );
    expect(wifi).toHaveTextContent('You');
    const pass = itemRow('boarding-pass.pdf');
    expect(pass.querySelector('.info')).toHaveTextContent('220 KB · 10:52');
    expect(
      within(pass).getByRole('button', { name: 'Delete' }),
    ).toBeInTheDocument();

    expect(c.querySelector('.timer')?.textContent).toMatch(
      /^Closes in \d+:\d\d if idle · Papaya can extend it$/,
    );
    expect(within(c).queryByRole('button', { name: 'Extend' })).toBeNull();
    const activity = c.querySelector('details.activity');
    expect(activity).not.toHaveAttribute('open');
    expect(activity).toHaveTextContent(
      'Only what involves you. Kept on this device, cleared when the clipboard closes.',
    );

    expect(
      within(c).queryByRole('button', { name: 'Close clipboard' }),
    ).toBeNull();
    await user.click(
      within(c).getByRole('button', { name: 'Leave clipboard' }),
    );
    expect(engine.leave).toHaveBeenCalledWith(MEMBER_CLIPBOARD_ID);
  });

  test.each([
    ['Text', 'Send text', 'textbox', 'text'],
    ['Secret', 'Send a secret', 'Secret', 'secret'],
  ] as const)(
    'a %s from Send something back goes to this clipboard only, the owner’s',
    async (title, dialogName, field, kind) => {
      // This tab's own clipboard is on the page too: nothing goes there.
      const { engine, user } = renderCards([ownerClipboard(), member()]);
      await user.click(within(card()).getByTitle(title));
      const dialog = await screen.findByRole('dialog', { name: dialogName });
      const input =
        field === 'textbox'
          ? within(dialog).getByRole('textbox')
          : within(dialog).getByLabelText(field);
      await user.type(input, 'hello');
      await user.click(within(dialog).getByRole('button', { name: 'Send' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(engine.addItems).toHaveBeenCalledExactlyOnceWith(
        MEMBER_CLIPBOARD_ID,
        [{ kind, text: 'hello' }],
      );
      expect(engine.startClipboard).not.toHaveBeenCalled();
    },
  );

  test('on a phone, Send something back opens the same menu, and sends to the owner’s clipboard only', async () => {
    setPhone();
    const { engine, user } = renderCards([ownerClipboard(), member()]);
    await user.click(
      within(card()).getByRole('button', { name: 'Send something back' }),
    );
    const menu = await screen.findByRole('menu', {
      name: 'Send something back',
    });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['Choose files', 'Paste clipboard', 'Text', 'Secret']);
    await user.click(within(menu).getByRole('menuitem', { name: 'Text' }));
    const dialog = await screen.findByRole('dialog', { name: 'Send text' });
    await user.type(within(dialog).getByRole('textbox'), 'hello');
    await user.click(within(dialog).getByRole('button', { name: 'Send' }));
    expect(engine.addItems).toHaveBeenCalledExactlyOnceWith(
      MEMBER_CLIPBOARD_ID,
      [{ kind: 'text', text: 'hello' }],
    );
  });

  test('Leave rate limited: the busy message, and Leave stays usable', async () => {
    const { engine, user } = renderCards([member()]);
    engine.leave.mockRejectedValueOnce(rateLimited());
    const leave = within(card()).getByRole('button', {
      name: 'Leave clipboard',
    });
    await user.click(leave);
    expect(await within(card()).findByRole('alert')).toHaveTextContent(BUSY);
    expect(leave).toBeEnabled();
    expect(engine.leave).toHaveBeenCalledTimes(1);
    await user.click(leave);
    expect(engine.leave).toHaveBeenCalledTimes(2);
  });

  test('the owner is one of the account’s devices: Leave and Close clipboard', async () => {
    const { engine, user } = renderCards([ownDevice()], { user: SAM });
    const c = card();
    expect(c.querySelector('summary .sub')).toHaveTextContent(
      'Clipboard R8F-2ZD · joined on its own · check code K7Q2',
    );
    expect(c.querySelector('.check-big')).toBeNull();
    await user.click(within(c).getByRole('button', { name: 'Leave' }));
    expect(engine.leave).toHaveBeenCalledWith(MEMBER_CLIPBOARD_ID);
    engine.close.mockRejectedValueOnce(rateLimited());
    const close = within(c).getByRole('button', { name: 'Close clipboard' });
    await user.click(close);
    expect(engine.close).toHaveBeenCalledWith(MEMBER_CLIPBOARD_ID);
    expect(await within(c).findByRole('alert')).toHaveTextContent(BUSY);
    expect(close).toBeEnabled();
  });

  test('an own device the owner invited: Leave and Close clipboard too', () => {
    renderCards(
      [
        member({
          clipboard: { onAccount: true },
          members: [selfMember({ via: Member_Via.INVITE })],
          join: { phase: 'joined', checkCode: 'K7Q2', how: 'invite' },
        }),
      ],
      { user: SAM, myDevices: [papayaDevice()] },
    );
    expect(within(card()).getByRole('button', { name: 'Leave' })).toBeEnabled();
    expect(
      within(card()).getByRole('button', { name: 'Close clipboard' }),
    ).toBeEnabled();
  });

  test('someone else’s account clipboard, joined with the code: no Close clipboard', () => {
    // The owner was logged in (on its account), but not to this account.
    renderCards([member({ clipboard: { onAccount: true } })], { user: SAM });
    expect(
      within(card()).getByRole('button', { name: 'Leave clipboard' }),
    ).toBeEnabled();
    expect(
      within(card()).queryByRole('button', { name: 'Close clipboard' }),
    ).toBeNull();
  });

  test('creation disabled: the message in place of Send something back, and no drop target', () => {
    renderCards([member()], { createDisabled: true, loginAvailable: true });
    const c = card();
    expect(c).not.toHaveAttribute('data-drop-clipboard');
    expect(
      within(c).queryByRole('heading', { name: 'Send something back' }),
    ).toBeNull();
    expect(
      within(c).getByText(
        'Anonymous sharing is temporarily unavailable. Log in to continue.',
      ),
    ).toBeInTheDocument();
    expect(within(c).getByRole('button', { name: 'Log in' })).toBeVisible();
  });

  test('a revealed secret leaves the page when the card folds', async () => {
    const { engine, user } = renderCards([member()]);
    engine.revealSecret.mockResolvedValue('hunter2');
    await user.click(
      within(itemRow('Secret')).getByRole('button', { name: 'Reveal' }),
    );
    expect(await screen.findByText('hunter2')).toBeInTheDocument();
    await user.click(card().querySelector(':scope > summary h2')!);
    await waitFor(() => expect(card()).not.toHaveAttribute('open'));
    await waitFor(() => expect(document.body).not.toHaveTextContent('hunter2'));
  });

  /** An invite from Papaya this device accepted, before any item opened. */
  const accepted = (o: Parameters<typeof memberClipboard>[0] = {}) =>
    member({
      members: [selfMember({ via: Member_Via.INVITE })],
      join: { phase: 'joined', checkCode: 'K7Q2', how: 'invite' },
      items: [],
      ...o,
    });

  test('an invite this device accepted waits for the owner, with its code highlighted; it can send already', async () => {
    const { engine, user } = renderCards([accepted()]);
    const c = card();
    expect(c.querySelector('summary .sub')).toHaveTextContent(
      'Clipboard R8F-2ZD · invited you',
    );
    expect(c.querySelector('.sum-end .chip')).toHaveTextContent('Waiting');
    expect(
      within(c).getByRole('heading', {
        name: 'You accepted. Waiting for Papaya to let you in',
      }),
    ).toBeVisible();
    expect(
      within(c).getByText("You'll see what they've shared once they do."),
    ).toBeVisible();
    expect(within(c).queryByText('From Papaya')).toBeNull();
    // Let into a clipboard with nothing in it, it couldn't tell.
    expect(
      within(c).getByRole('heading', { name: 'Send something back' }),
    ).toBeVisible();
    await user.click(
      within(c).getByRole('button', { name: 'Leave clipboard' }),
    );
    expect(engine.leave).toHaveBeenCalledWith(MEMBER_CLIPBOARD_ID);
  });

  test('once an item of the owner’s opened, it is in', () => {
    renderCards([
      accepted({
        items: fromPapaya(),
        join: { phase: 'joined', how: 'invite' },
      }),
    ]);
    const c = card();
    expect(c).not.toHaveTextContent('Waiting');
    expect(c.querySelector('summary .sub')).toHaveTextContent(
      'Clipboard R8F-2ZD · joined with an invite',
    );
    expect(c.querySelector('.sum-end .chip')).toHaveTextContent('Open');
    expect(
      within(c).getByRole('heading', { name: 'From Papaya' }),
    ).toBeVisible();
  });

  test('the owner left before anything opened: it says so, and waits no more', () => {
    renderCards([accepted({ clipboard: { ownerState: MemberState.GONE } })]);
    const c = card();
    expect(c).not.toHaveTextContent('Waiting');
    expect(
      within(c).getByText(
        'They left before sharing anything with this device. Ask for a new invite.',
      ),
    ).toBeVisible();
    expect(within(c).getByText('Papaya has left.')).toBeVisible();
    expect(c.querySelector('.check-big')).toBeNull();
  });

  test('an accepted invite’s code, and its tip', () => {
    renderCards([accepted()]);
    const c = card();
    const code = c.querySelector('.check-big .check');
    expect(code).toHaveTextContent('Check code K7Q2');
    expect(code).toHaveAttribute(
      'data-tip',
      "Papaya sees the same code next to your name. If it's different, leave: someone may be in between.",
    );
  });
});

describe('the owner left', () => {
  test('"Papaya has left. …" and no Send something back', async () => {
    const { engine, user } = renderCards([
      member({ clipboard: { ownerState: MemberState.GONE } }),
    ]);
    const c = card();
    expect(
      within(c).getByText(
        'Papaya has left. You can still download what they shared until it closes.',
      ),
    ).toBeInTheDocument();
    expect(
      within(c).queryByRole('heading', { name: 'Send something back' }),
    ).toBeNull();
    expect(within(c).queryByLabelText('Add files')).toBeNull();
    expect(c).not.toHaveAttribute('data-drop-clipboard');
    expect(c.querySelector('.timer')).not.toHaveTextContent('can extend it');
    // What they shared still downloads.
    await user.click(
      within(itemRow('quarterly-report.pdf')).getByRole('button', {
        name: 'Download',
      }),
    );
    expect(engine.download).toHaveBeenCalled();
  });
});

describe('waiting for approval', () => {
  /** This tab asked to join Papaya's clipboard with the code. */
  const asking = (join = joinView()) =>
    memberClipboard({
      members: [selfMember({ status: Member_Status.PENDING })],
      join,
    });

  test('"Waiting for Papaya to let you in", how this device appears, and the code highlighted', async () => {
    const { engine, user } = renderCards([asking()]);
    const c = card();
    expect(c).toHaveAttribute('open');
    expect(c).not.toHaveAttribute('data-drop-clipboard');
    expect(c.querySelector('.sum-end .chip')).toHaveTextContent('Waiting');
    expect(
      within(c).getByRole('heading', {
        name: 'Waiting for Papaya to let you in',
      }),
    ).toBeInTheDocument();
    // Two lines, as the mockup breaks them.
    expect(c.querySelector('.wait .sub')).toHaveTextContent(
      /^You're asking to join clipboard R8F-2ZD from Papaya · iOS · Safari\.\s?You'll see what they've shared once they approve\.$/,
    );
    expect(c.querySelector('.wait .sub br')).not.toBeNull();
    expect(c.querySelector('.appear')).toHaveTextContent(
      'You appear to them as Mango · macOS · Chrome',
    );
    const code = c.querySelector('.check-big .check');
    expect(code).toHaveTextContent('Check code K7Q2');
    expect(code).toHaveAttribute(
      'data-tip',
      "Papaya sees the same code next to your request. If it's different, cancel: someone may be in between.",
    );
    expect(code).toHaveAccessibleDescription(code!.getAttribute('data-tip')!);
    await user.click(within(c).getByRole('button', { name: 'Cancel' }));
    expect(engine.cancelJoin).toHaveBeenCalledWith(MEMBER_CLIPBOARD_ID);
  });

  test('until the code is in, the card waits without it', () => {
    renderCards([asking({ phase: 'waiting-answer', how: 'code' })]);
    expect(
      within(card()).getByRole('heading', {
        name: 'Waiting for Papaya to let you in',
      }),
    ).toBeInTheDocument();
    expect(card().querySelector('.check')).toBeNull();
  });
});

describe('a new own device', () => {
  /** Mango (the owner device) as Work MacBook, this device, sees it. */
  const workMacBook = {
    deviceId: 'device-work',
    name: 'Work MacBook',
    info: create(DeviceInfoSchema, {
      name: 'Work MacBook',
      type: DeviceInfo_Type.DESKTOP,
      os: DeviceInfo_Os.MACOS,
      client: DeviceInfo_Client.SAFARI,
    }),
  };
  const mangos = (status: Member_Status, phase: 'revealed' | 'joined') =>
    accountClipboard({
      role: 'member',
      clipboard: {
        viewer: Clipboard_Viewer.MEMBER,
        owner: {
          deviceId: 'device-mango',
          info: {
            name: 'Mango',
            type: DeviceInfo_Type.DESKTOP,
            os: DeviceInfo_Os.MACOS,
            client: DeviceInfo_Client.CHROME,
          },
        },
      },
      members: [
        selfMember({
          deviceId: 'device-work',
          info: workMacBook.info,
          via: Member_Via.ACCOUNT,
          status,
        }),
      ],
      join: { phase, checkCode: 'K7Q2', how: 'account' },
    });

  test('"Waiting for Mango to trust this device", the code K7Q2 in normal weight, no button; still so once joined', () => {
    const { engine } = renderCards(
      [mangos(Member_Status.PENDING, 'revealed')],
      { self: workMacBook, user: SAM },
    );
    const c = cardOf(ACCOUNT_CLIPBOARD_ID);
    expect(
      within(c).getByRole('heading', {
        name: 'Waiting for Mango to trust this device',
      }),
    ).toBeInTheDocument();
    expect(c).toHaveAttribute('open');
    expect(c.querySelector('.check-big')).toBeNull();
    expect(c.querySelector('.check')).toHaveTextContent('check code K7Q2');
    expect(within(c).queryByRole('button')).toBeNull();

    act(() =>
      engine.set({
        clipboards: [mangos(Member_Status.JOINED, 'joined')],
      }),
    );
    const joined = cardOf(ACCOUNT_CLIPBOARD_ID);
    expect(
      within(joined).getByRole('heading', { name: 'From Mango' }),
    ).toBeInTheDocument();
    expect(joined.querySelector('.check-big')).toBeNull();
    expect(joined.querySelector('summary .check')).toHaveTextContent(
      'check code K7Q2',
    );
  });
});

describe('the owner device inactive', () => {
  test('"Open clipboard.now on Work MacBook so this device can join" with Close clipboard', async () => {
    const { engine, user } = renderCards(
      [
        accountClipboard({
          clipboard: { ownerState: MemberState.INACTIVE },
          join: { phase: 'ended', error: 'owner-inactive' },
        }),
      ],
      { user: SAM },
    );
    const c = cardOf(ACCOUNT_CLIPBOARD_ID);
    expect(c).not.toHaveAttribute('open');
    expect(
      within(c).getByRole('heading', {
        name: 'From Work MacBook · macOS · Safari',
      }),
    ).toBeInTheDocument();
    expect(c.querySelector('.sum-end .chip')).toHaveTextContent('Waiting');
    expect(c.querySelector('.timer.warn')?.textContent).toMatch(
      /^Open clipboard\.now on Work MacBook so this device can join\. Closes in \d+:\d\d if nothing happens\.$/,
    );
    await user.click(
      within(c).getByRole('button', { name: 'Close clipboard' }),
    );
    expect(engine.close).toHaveBeenCalledWith(ACCOUNT_CLIPBOARD_ID);
  });
});

describe('an invite', () => {
  /** Papaya invited this device from "On this network". */
  const invited = (join = joinView()) =>
    memberClipboard({
      members: [
        selfMember({ via: Member_Via.INVITE, status: Member_Status.INVITED }),
      ],
      join,
    });

  test('the code at once, highlighted, with Accept and Decline', async () => {
    const { engine, user } = renderCards([invited()]);
    const c = card();
    expect(c).toHaveAttribute('open');
    expect(c).not.toHaveAttribute('data-drop-clipboard');
    const code = c.querySelector('.check-big .check');
    expect(code).toHaveTextContent('Check code K7Q2');
    await user.click(within(c).getByRole('button', { name: 'Accept' }));
    await waitFor(() =>
      expect(engine.acceptInvite).toHaveBeenCalledWith(MEMBER_CLIPBOARD_ID),
    );
    await user.click(within(c).getByRole('button', { name: 'Decline' }));
    expect(engine.declineInvite).toHaveBeenCalledWith(MEMBER_CLIPBOARD_ID);
  });
});

describe('another tab', () => {
  test('a clipboard another tab of this browser is in: "Open in another tab"', () => {
    renderCards([
      memberClipboard({
        role: 'other-tab',
        members: [],
        join: undefined,
        clipboard: { viewer: Clipboard_Viewer.OTHER_TAB },
      }),
    ]);
    const c = card();
    expect(c).not.toHaveAttribute('open');
    expect(c).not.toHaveAttribute('data-drop-clipboard');
    expect(within(c).getByText('Open in another tab')).toBeInTheDocument();
    expect(within(c).queryByRole('button')).toBeNull();
  });
});

describe('a code that found a closed clipboard', () => {
  test('"This clipboard has closed. Ask for a new code."', async () => {
    const { engine, user } = renderCards([
      memberClipboard({
        role: 'none',
        members: [],
        clipboard: { id: 'code:7Q4KX9', code: '7Q4KX9', owner: undefined },
        join: { phase: 'ended', error: 'closed', how: 'code' },
      }),
    ]);
    const c = cardOf('code:7Q4KX9');
    expect(c).toHaveTextContent('Clipboard 7Q4-KX9');
    expect(
      within(c).getByText('This clipboard has closed. Ask for a new code.'),
    ).toBeInTheDocument();
    await user.click(within(c).getByRole('button', { name: 'Dismiss' }));
    expect(engine.cancelJoin).toHaveBeenCalledWith('code:7Q4KX9');
  });
});

describe('a clipboard that closed before the owner let this device in', () => {
  const closed = (how: 'code' | 'invite') =>
    memberClipboard({
      role: 'none',
      members: [],
      clipboard: {
        id: 'code:R8F2ZD',
        state: Clipboard_State.CLOSED,
        ownerState: MemberState.UNKNOWN,
      },
      join: { phase: 'ended', error: 'not-let-in', how },
    });

  test('asked with the code: who closed it, "Closed", and Dismiss', async () => {
    const { engine, user } = renderCards([closed('code')]);
    const c = cardOf('code:R8F2ZD');
    expect(c).toHaveAttribute('open');
    expect(c.querySelector('.sum-end .chip')).toHaveTextContent('Closed');
    expect(
      within(c).getByRole('heading', { name: 'From Papaya · iOS · Safari' }),
    ).toBeVisible();
    expect(
      within(c).getByText(
        'This clipboard closed before Papaya let you in. Ask for a new code.',
      ),
    ).toBeVisible();
    await user.click(within(c).getByRole('button', { name: 'Dismiss' }));
    expect(engine.cancelJoin).toHaveBeenCalledWith('code:R8F2ZD');
  });

  test('an accepted invite: it can’t tell whether it was let in, so it doesn’t say', () => {
    renderCards([closed('invite')]);
    expect(
      within(cardOf('code:R8F2ZD')).getByText(
        'This clipboard has closed. Ask for a new invite.',
      ),
    ).toBeVisible();
  });

  test('others are still in it: the owner left', () => {
    renderCards([
      memberClipboard({
        members: [selfMember({ status: Member_Status.CANCELLED })],
        clipboard: { ownerState: MemberState.GONE },
        join: { phase: 'ended', error: 'cancelled', how: 'code' },
      }),
    ]);
    expect(
      within(card()).getByText(
        'Papaya left before letting you in. Ask for a new code.',
      ),
    ).toBeVisible();
  });
});

describe('a full clipboard, and the clipboard limit', () => {
  const refused = (error: 'full' | 'clipboard-limit') =>
    memberClipboard({
      role: 'none',
      members: [],
      join: { phase: 'ended', error, how: 'code' },
    });

  test('full: "This clipboard is full"', () => {
    renderCards([refused('full')]);
    expect(within(card()).getByText('This clipboard is full')).toBeVisible();
  });

  test('at the clipboard limit, anonymous: "You\'re already in a clipboard."', () => {
    renderCards([refused('clipboard-limit')]);
    expect(
      within(card()).getByText("You're already in a clipboard."),
    ).toBeVisible();
  });
});

describe('this device only', () => {
  test('a clipboard started before login: "This device only", folded', async () => {
    const invoice = itemState({
      mine: true,
      item: { size: 640n * 1024n },
      header: { fileName: 'invoice-0921.pdf', contentSize: 640n * 1024n },
    });
    const { engine, user } = renderCards(
      [ownerClipboard({ localOnly: true, items: [invoice] })],
      { user: SAM },
    );
    const c = cardOf(OWNER_CLIPBOARD_ID);
    expect(c).not.toHaveAttribute('open');
    expect(c.querySelector('.sum-end .chip')).toHaveTextContent(
      'This device only',
    );
    expect(c.querySelector('.sum-end .chip')).toHaveClass('grey');
    expect(
      within(c).getByRole('heading', { name: 'Clipboard 7Q4-KX9' }),
    ).toBeInTheDocument();
    expect(
      within(c).getByText(
        "Started here before you logged in · 1 file · your other devices don't see it",
      ),
    ).toBeInTheDocument();
    expect(within(c).getByText('invoice-0921.pdf')).toBeInTheDocument();
    await user.click(
      within(c).getByRole('button', { name: 'Close clipboard' }),
    );
    expect(engine.close).toHaveBeenCalledWith(OWNER_CLIPBOARD_ID);
  });
});
