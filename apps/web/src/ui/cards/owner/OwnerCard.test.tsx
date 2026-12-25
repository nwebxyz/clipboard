// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import {
  CLIPBOARD_MAX_LIFETIME,
  CLOSING_SOON,
  HOUR,
  MINUTE,
  SECOND,
} from '@clipboard/config';
import {
  AccessError_Reason,
  AccessErrorSchema,
  Clipboard_State,
  DeviceInfo_Client,
  DeviceInfo_Os,
  DeviceInfo_Type,
  Event_LimitsSchema,
  Item_Kind,
  Member_Status,
  Member_Via,
} from '@clipboard/proto-gen';
import { codeLink } from '@clipboard/protocol';
import { Code, ConnectError } from '@connectrpc/connect';
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { create as createQr } from 'qrcode';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ActivityEntry } from '@clipboard/protocol';
import {
  itemState,
  memberView,
  OWNER_CLIPBOARD_ID,
  ownerClipboard,
} from '../../testing/fixtures';
import {
  cardOf,
  renderCards,
  setSystemClipboard,
} from '../../testing/renderCards';
import { resetMedia, setNarrowWindow, setPhone } from '../../testing/media';
import { rateLimited, transferOf } from '../../testing/renderStart';

const BUSY = 'Too busy right now. Try again in a moment.';
const CREATE_DISABLED =
  'Anonymous sharing is temporarily unavailable. Log in to continue.';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetMedia();
  Reflect.deleteProperty(navigator, 'clipboard');
});

/** A time today, in this machine's time zone, as epoch milliseconds. */
const at = (h: number, m: number) => new Date(2026, 11, 13, h, m).getTime();

const lychee = () =>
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
    },
    checkCode: '9HXW',
  });

const sam = () =>
  memberView({
    member: {
      id: 'member-sam',
      deviceId: 'device-sam',
      info: {
        name: "Sam's iPhone",
        type: DeviceInfo_Type.MOBILE,
        os: DeviceInfo_Os.IOS,
        client: DeviceInfo_Client.APP,
      },
      via: Member_Via.ACCOUNT,
    },
  });

const kiwi = () => memberView({ member: { via: Member_Via.INVITE } });

const chip = () => cardOf(OWNER_CLIPBOARD_ID).querySelector('.sum-end .chip');
const timer = () => document.querySelector('.timer');

describe('the owner card', () => {
  test('the mockup heading, folded open, with Add more and the right column', () => {
    renderCards([ownerClipboard()]);
    const card = cardOf(OWNER_CLIPBOARD_ID);
    expect(card).toHaveClass('paper', 'clip');
    expect(card).toHaveAttribute('open');
    expect(
      within(card).getByRole('heading', { name: 'Clipboard 7Q4-KX9' }),
    ).toBeInTheDocument();
    expect(
      within(card).getByText(
        'Started here · everyone you let in gets what you add',
      ),
    ).toBeInTheDocument();
    expect(
      within(card).getByRole('heading', { name: 'Add more' }),
    ).toBeInTheDocument();
    expect(
      within(card).getByText('Drop here, paste or choose'),
    ).toBeInTheDocument();
    for (const title of ['Files', 'Paste clipboard', 'Text', 'Secret']) {
      expect(within(card).getByTitle(title)).toHaveClass('iconbtn');
    }
    expect(
      within(card).getByRole('heading', { name: 'In this clipboard' }),
    ).toBeInTheDocument();
    expect(
      within(card).getByText(
        'Each device sees only you and what you share. What they send comes only to you.',
      ),
    ).toBeInTheDocument();
    expect(chip()).toHaveTextContent('Open');
  });
});

describe('code sharing', () => {
  test('the code as 7Q4-KX9, the link without its scheme, and the note', () => {
    renderCards([ownerClipboard()]);
    const share = document.querySelector('.share')!;
    expect(
      within(share as HTMLElement).getByText(
        'Invite with the code, link or QR',
      ),
    ).toHaveClass('label');
    expect(share.querySelector('.url code')).toHaveTextContent(
      `${location.host}/#7Q4-KX9`,
    );
    expect(share.querySelector('small')).toHaveTextContent(
      'Code 7Q4-KX9. You approve each person before they get anything.',
    );
  });

  test('Copy writes the link through the system clipboard', async () => {
    const { user } = renderCards([ownerClipboard()]);
    const writeText = vi.fn(async () => {});
    setSystemClipboard({ writeText });
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith(codeLink(location.origin, '7Q4KX9'));
  });

  test('on a phone, the link has its own line, with Copy link and New code under it', async () => {
    setPhone();
    const { engine, user } = renderCards([ownerClipboard()]);
    const writeText = vi.fn(async () => {});
    setSystemClipboard({ writeText });
    const url = document.querySelector<HTMLElement>('.share .url')!;
    expect(url).toHaveTextContent(`${location.host}/#7Q4-KX9`);
    expect(within(url).queryByRole('button')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(writeText).toHaveBeenCalledWith(codeLink(location.origin, '7Q4KX9'));
    await user.click(screen.getByRole('button', { name: 'New code' }));
    expect(engine.newCode).toHaveBeenCalledWith(OWNER_CLIPBOARD_ID);
  });

  test('a refused copy says so', async () => {
    const { user } = renderCards([ownerClipboard()]);
    setSystemClipboard({
      writeText: vi.fn(async () => Promise.reject(new Error('no'))),
    });
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't copy the link. Select it and copy it.",
    );
  });

  test('the QR code holds the link, drawn as the mockup draws it', () => {
    renderCards([ownerClipboard()]);
    const qr = screen.getByRole('img', { name: 'QR code' });
    const size = createQr(codeLink(location.origin, '7Q4KX9')).modules.size;
    expect(qr).toHaveClass('qr');
    expect(qr).toHaveAttribute('viewBox', `0 0 ${size} ${size}`);
    expect(qr).toHaveAttribute('shape-rendering', 'crispEdges');
    const path = qr.querySelector('path')!;
    expect(path.getAttribute('d')).toMatch(/^M0 0h7v1h-7z/);
    expect(path).toHaveAttribute('style', 'fill: var(--ink);');
  });

  describe('the bigger QR code', () => {
    const small = () =>
      screen.getByRole('button', { name: 'Show a bigger QR code' });
    const big = () => screen.queryByRole('dialog', { name: 'QR code' });
    const modules = (el: Element) =>
      el.querySelector('svg.qr path')!.getAttribute('d');

    test('a mouse over the code opens it, with the same link', async () => {
      const { user } = renderCards([ownerClipboard()]);
      expect(big()).toBeNull();
      await user.hover(small());
      expect(big()).toBeVisible();
      expect(modules(big()!)).toBe(modules(small()));
    });

    /**
     * A mouse goes from one element to another as a browser reports it:
     * each event names the other element, which user-event leaves out.
     */
    const moveMouse = (from: Element, to: Element) => {
      fireEvent.pointerOut(from, { relatedTarget: to, pointerType: 'mouse' });
      fireEvent.pointerOver(to, { relatedTarget: from, pointerType: 'mouse' });
    };

    test('it stays while the mouse is on it, and goes when the mouse leaves', () => {
      renderCards([ownerClipboard()]);
      const title = screen.getByRole('heading', { name: 'Add more' });
      moveMouse(title, small());
      moveMouse(small(), big()!);
      expect(big()).toBeVisible();
      moveMouse(big()!, title);
      expect(big()).toBeNull();
    });

    test('a tap opens it, and it stays when the finger lifts', async () => {
      const { user } = renderCards([ownerClipboard()]);
      await user.pointer([
        { keys: '[TouchA>]', target: small() },
        { keys: '[/TouchA]' },
      ]);
      expect(big()).toBeVisible();
    });

    test('Close closes it, and the focus goes back to the code', async () => {
      const { user } = renderCards([ownerClipboard()]);
      await user.click(small());
      await user.click(within(big()!).getByRole('button', { name: 'Close' }));
      expect(big()).toBeNull();
      expect(small()).toHaveFocus();
    });

    test('Enter opens it and Escape closes it', async () => {
      const { user } = renderCards([ownerClipboard()]);
      small().focus();
      await user.keyboard('{Enter}');
      expect(big()).toBeVisible();
      expect(small()).toHaveAttribute('aria-expanded', 'true');
      await user.keyboard('{Escape}');
      expect(big()).toBeNull();
      expect(small()).toHaveAttribute('aria-expanded', 'false');
    });

    test('a tap elsewhere closes it, a tap on it does not', async () => {
      const { user } = renderCards([ownerClipboard()]);
      await user.pointer({ keys: '[TouchA]', target: small() });
      await user.pointer({ keys: '[TouchA]', target: big()! });
      expect(big()).toBeVisible();
      await user.pointer({
        keys: '[TouchA]',
        target: screen.getByText('In this clipboard'),
      });
      expect(big()).toBeNull();
    });
  });

  test('New code calls newCode; rate limited, it says busy and stays usable', async () => {
    const { engine, user } = renderCards([ownerClipboard()]);
    engine.newCode.mockRejectedValueOnce(rateLimited());
    const button = screen.getByRole('button', { name: 'New code' });
    await user.click(button);
    expect(engine.newCode).toHaveBeenCalledWith(OWNER_CLIPBOARD_ID);
    expect(await screen.findByText(BUSY)).toBeInTheDocument();
    expect(button).toBeEnabled();
    await user.click(button);
    expect(engine.newCode).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByText(BUSY)).toBeNull());
  });
});

describe('the device count', () => {
  test('"2 of 10 devices" counts joined members against max_devices', () => {
    renderCards([
      ownerClipboard({
        members: [kiwi(), sam(), lychee()],
        clipboard: { maxDevices: 10 },
      }),
    ]);
    expect(screen.getByText('2 of 10 devices')).toHaveClass('chip');
  });

  test('without max_devices, only the count', () => {
    renderCards([ownerClipboard({ members: [kiwi(), sam(), lychee()] })]);
    expect(screen.getByText('2 devices')).toHaveClass('chip');
    cleanup();
    renderCards([ownerClipboard({ members: [kiwi()] })]);
    expect(screen.getByText('1 device')).toHaveClass('chip');
  });
});

describe('the countdown', () => {
  /** An owner clipboard whose idle close is `left` from now. */
  function closingIn(left: number, idleTtlMs = 7 * MINUTE) {
    return ownerClipboard({
      idleTtlMs,
      clipboard: { idleExpiresAt: timestampFromMs(Date.now() + left) },
    });
  }

  test('"Closes in 9:12 if idle" from idle_expires_at, ticking', () => {
    vi.useFakeTimers({ now: at(10, 0) });
    renderCards(
      [closingIn(9 * MINUTE + 12 * SECOND)],
      {},
      { fakeTimers: true },
    );
    expect(timer()).toHaveClass('timer');
    expect(timer()).not.toHaveClass('warn');
    expect(timer()!.querySelector('.t')).toHaveTextContent(
      'Closes in 9:12 if idle',
    );
    act(() => vi.advanceTimersByTime(SECOND));
    expect(timer()!.querySelector('.t')).toHaveTextContent(
      'Closes in 9:11 if idle',
    );
    expect(chip()).toHaveTextContent('Open');
  });

  test('says to keep the tab open, and on a phone to stay on the page', () => {
    renderCards([ownerClipboard()]);
    expect(timer()).toHaveTextContent(
      'Keep this tab open, or nobody else can join.',
    );
    cleanup();
    setPhone();
    renderCards([ownerClipboard()]);
    expect(timer()).toHaveTextContent(
      'Stay on this page, or nobody else can join.',
    );
  });

  test('a snapshot that moves the idle close counts from now, not from the last tick', () => {
    vi.useFakeTimers({ now: at(10, 0) });
    const { engine } = renderCards(
      [closingIn(5 * MINUTE, 10 * MINUTE)],
      {},
      { fakeTimers: true },
    );
    // Between two ticks, activity or Extend moves the idle close a full idle
    // TTL from now: it never shows more than that.
    act(() => vi.advanceTimersByTime(600));
    act(() =>
      engine.set({ clipboards: [closingIn(10 * MINUTE, 10 * MINUTE)] }),
    );
    expect(timer()!.querySelector('.t')).toHaveTextContent(
      'Closes in 10:00 if idle',
    );
  });

  test('at 0 it says "Closing" while the clipboard is still open', () => {
    vi.useFakeTimers({ now: at(10, 0) });
    const { engine } = renderCards(
      [closingIn(SECOND)],
      {},
      { fakeTimers: true },
    );
    act(() => vi.advanceTimersByTime(SECOND));
    expect(timer()!.querySelector('.t')).toHaveTextContent(/^Closing$/);
    expect(chip()).toHaveTextContent('Closing');
    expect(engine.getState().clipboards[0]!.clipboard.state).toBe(
      Clipboard_State.OPEN,
    );
    expect(cardOf(OWNER_CLIPBOARD_ID)).toBeInTheDocument();
    expect(engine.close).not.toHaveBeenCalled();
  });

  test('"Closing soon" once less than CLOSING_SOON is left, with Extend to …', () => {
    vi.useFakeTimers({ now: at(10, 0) });
    renderCards([closingIn(CLOSING_SOON - SECOND)], {}, { fakeTimers: true });
    expect(chip()).toHaveTextContent('Closing soon');
    expect(chip()).toHaveClass('warn');
    expect(timer()).toHaveClass('warn');
    // A full idle TTL from now: 7 minutes in this clipboard.
    expect(screen.getByRole('button', { name: 'Extend to 7:00' })).toHaveClass(
      'btn-primary',
    );
  });

  test('a partial snapshot shows no countdown, and nothing breaks', () => {
    renderCards([ownerClipboard({ clipboard: { idleExpiresAt: undefined } })]);
    expect(timer()).toBeNull();
    expect(chip()).toHaveTextContent('Open');
  });
});

describe('Extend', () => {
  test('its tooltip says where extendTargetMs takes it; it calls extend', async () => {
    vi.useFakeTimers({ now: at(10, 0) });
    const { engine } = renderCards(
      [
        ownerClipboard({
          idleTtlMs: 7 * MINUTE,
          clipboard: {
            idleExpiresAt: timestampFromMs(Date.now() + 5 * MINUTE),
          },
        }),
      ],
      {},
      { fakeTimers: true },
    );
    const extend = screen.getByRole('button', { name: 'Extend' });
    expect(extend).toHaveClass('btn-text');
    expect(extend).toHaveAttribute('title', 'Extend to 7:00');
    await act(async () => fireEvent.click(extend));
    expect(engine.extend).toHaveBeenCalledWith(OWNER_CLIPBOARD_ID);
  });

  test('near the maximum lifetime it extends only up to it', () => {
    vi.useFakeTimers({ now: at(10, 0) });
    renderCards(
      [
        ownerClipboard({
          idleTtlMs: 10 * MINUTE,
          clipboard: {
            idleExpiresAt: timestampFromMs(Date.now() + 4 * MINUTE),
            maxExpiresAt: timestampFromMs(Date.now() + 5 * MINUTE),
          },
        }),
      ],
      {},
      { fakeTimers: true },
    );
    expect(screen.getByRole('button', { name: 'Extend' })).toHaveAttribute(
      'title',
      'Extend to 5:00',
    );
  });

  test('rate limited, it says busy and stays usable', async () => {
    const { engine, user } = renderCards([ownerClipboard()]);
    engine.extend.mockRejectedValueOnce(rateLimited());
    const extend = screen.getByRole('button', { name: 'Extend' });
    await user.click(extend);
    expect(await screen.findByText(BUSY)).toBeInTheDocument();
    expect(extend).toBeEnabled();
  });

  test('at the lifetime cap, greyed out, with "Clipboards last up to 24 hours"', () => {
    vi.useFakeTimers({ now: at(10, 0) });
    const closes = timestampFromMs(Date.now() + 6 * MINUTE + 30 * SECOND);
    renderCards(
      [
        ownerClipboard({
          clipboard: {
            createdAt: timestampFromMs(
              Date.now() + 6 * MINUTE + 30 * SECOND - CLIPBOARD_MAX_LIFETIME,
            ),
            idleExpiresAt: closes,
            maxExpiresAt: closes,
          },
        }),
      ],
      {},
      { fakeTimers: true },
    );
    expect(timer()).toHaveClass('hard');
    expect(timer()).toHaveTextContent('Closes in 6:30');
    expect(timer()).not.toHaveTextContent('if idle');
    expect(
      screen.getByText('Clipboards last up to 24 hours'),
    ).toBeInTheDocument();
    const extend = screen.getByRole('button', { name: 'Extend' });
    expect(extend).toBeDisabled();
    expect(extend).toHaveAttribute('title', 'Maximum clipboard length reached');
    expect(chip()).toHaveTextContent('Closing');
  });

  test('the lifetime it names is the clipboard’s own', () => {
    vi.useFakeTimers({ now: at(10, 0) });
    const closes = timestampFromMs(Date.now() + MINUTE);
    renderCards(
      [
        ownerClipboard({
          clipboard: {
            createdAt: timestampFromMs(Date.now() + MINUTE - 5 * HOUR),
            idleExpiresAt: closes,
            maxExpiresAt: closes,
          },
        }),
      ],
      {},
      { fakeTimers: true },
    );
    expect(
      screen.getByText('Clipboards last up to 5 hours'),
    ).toBeInTheDocument();
  });
});

describe('who waits for an answer', () => {
  const cardBody = () => cardOf(OWNER_CLIPBOARD_ID).querySelector('.cbody')!;
  const names = (el: Element) =>
    [...el.querySelectorAll('.dn')].map((n) => n.textContent);
  const waiting = () =>
    ownerClipboard({
      members: [
        kiwi(),
        lychee(),
        memberView({
          member: {
            id: 'member-fig',
            info: { name: 'Fig' },
            via: Member_Via.INVITE,
          },
          awaitingLetIn: true,
          checkCode: 'K7Q2',
        }),
      ],
    });

  test('on a phone, first on the card, and once', async () => {
    setPhone();
    const { engine, user } = renderCards([waiting()]);
    const [asking, ...rest] = [...cardBody().children];
    expect(names(asking!)).toEqual([
      'Lychee asks to join · check code 9HXW',
      'Fig accepted · check code K7Q2',
    ]);
    expect(rest.flatMap(names)).toEqual(['Kiwi']);
    await user.click(
      within(asking as HTMLElement).getByRole('button', { name: 'Approve' }),
    );
    expect(engine.approve).toHaveBeenCalledWith(
      OWNER_CLIPBOARD_ID,
      'member-lychee',
    );
  });

  test('nobody waits: nothing above Add more', () => {
    setPhone();
    renderCards([ownerClipboard({ members: [kiwi()] })]);
    expect(cardBody().children).toHaveLength(2);
  });

  test('on a desktop, with the others, in "In this clipboard"', () => {
    renderCards([waiting()]);
    expect(cardBody().children).toHaveLength(2);
    expect(names(cardBody().children[1]!)).toEqual([
      'Kiwi',
      'Lychee asks to join · check code 9HXW',
      'Fig accepted · check code K7Q2',
    ]);
  });
});

describe('activity', () => {
  test('folded, newest first, in the mockup’s wording', () => {
    const log: ActivityEntry[] = [
      { atMs: at(10, 38), kind: 'sent', itemId: 'item-report' },
      { atMs: at(10, 40), kind: 'accepted-invite', memberId: 'member-kiwi' },
      { atMs: at(10, 41), kind: 'joined-on-its-own', memberId: 'member-sam' },
      {
        atMs: at(10, 42),
        kind: 'downloaded',
        memberId: 'member-kiwi',
        itemId: 'item-report',
      },
      {
        atMs: at(10, 44),
        kind: 'sent',
        memberId: 'member-kiwi',
        itemId: 'item-notes',
      },
      { atMs: at(10, 44), kind: 'asked-to-join', memberId: 'member-lychee' },
    ];
    renderCards([
      ownerClipboard({
        clipboard: { createdAt: timestampFromMs(at(10, 38)) },
        members: [kiwi(), sam(), lychee()],
        items: [
          itemState({ mine: true, readable: false }),
          itemState({
            item: {
              id: 'item-notes',
              memberId: 'member-kiwi',
              kind: Item_Kind.FILE,
            },
            header: { fileName: 'meeting-notes.txt', mimeType: 'text/plain' },
          }),
        ],
        log,
      }),
    ]);
    const activity = document.querySelector('details.activity')!;
    expect(activity).not.toHaveAttribute('open');
    expect(
      within(activity as HTMLElement).getByRole('heading', {
        name: 'Activity',
      }),
    ).toBeInTheDocument();
    expect(activity).toHaveTextContent(
      'Kept on this device only. Cleared when the clipboard closes.',
    );
    const lines = [...activity.querySelectorAll('.log li')].map(
      (li) => li.textContent,
    );
    expect(lines).toEqual([
      '10:44Lychee asked to join with the code',
      '10:44Kiwi sent meeting-notes.txt',
      '10:42Kiwi downloaded quarterly-report.pdf',
      "10:41Sam's iPhone joined on its own",
      '10:40Kiwi accepted your invite and joined',
      '10:38You added quarterly-report.pdf · clipboard started',
    ]);
    const first = activity.querySelector('.log li')!;
    expect(first.querySelector('time')).toHaveTextContent('10:44');
    expect(first.querySelector('b')).toHaveTextContent('Lychee');
  });
});

describe('Close clipboard', () => {
  test('calls close; rate limited, it says busy and stays usable', async () => {
    const { engine, user } = renderCards([ownerClipboard()]);
    const close = screen.getByRole('button', { name: 'Close clipboard' });
    expect(close).toHaveClass('btn-danger');
    engine.close.mockRejectedValueOnce(rateLimited());
    await user.click(close);
    expect(engine.close).toHaveBeenCalledWith(OWNER_CLIPBOARD_ID);
    expect(await screen.findByText(BUSY)).toBeInTheDocument();
    expect(close).toBeEnabled();
    await user.click(close);
    expect(engine.close).toHaveBeenCalledTimes(2);
  });
});

describe('Add more', () => {
  const pdf = new File(['%PDF'], 'report.pdf', { type: 'application/pdf' });

  const addMore = () =>
    screen.getByRole('heading', { name: 'Add more' }).closest('.drop')!;

  test('the card takes drops: data-drop-clipboard is its ID', () => {
    renderCards([ownerClipboard()]);
    expect(cardOf(OWNER_CLIPBOARD_ID)).toHaveAttribute(
      'data-drop-clipboard',
      OWNER_CLIPBOARD_ID,
    );
  });

  test('a file dropped on it goes to this clipboard, and a drag lights it up', () => {
    const { engine } = renderCards([ownerClipboard()]);
    const dataTransfer = transferOf([pdf]);
    fireEvent.dragOver(addMore(), { dataTransfer });
    expect(addMore()).toHaveClass('hover');
    expect(screen.getByRole('button', { name: 'Send' })).not.toHaveClass(
      'hover',
    );
    fireEvent.drop(addMore(), { dataTransfer });
    expect(addMore()).not.toHaveClass('hover');
    expect(engine.addItems).toHaveBeenCalledWith(OWNER_CLIPBOARD_ID, [
      { kind: 'file', file: pdf },
    ]);
    expect(engine.startClipboard).not.toHaveBeenCalled();
  });

  test('Add more stays a heading with a button in it: Enter or Space chooses files, so does a click on the zone, ⌘V there pastes', async () => {
    const { engine, user } = renderCards([ownerClipboard()]);
    const heading = screen.getByRole('heading', { name: 'Add more' });
    const button = screen.getByRole('button', { name: 'Add more' });
    expect(heading).toContainElement(button);
    expect(button.tagName).toBe('BUTTON');
    expect(button).toHaveAccessibleDescription('Drop here, paste or choose');
    const picked: string[] = [];
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (
      this: HTMLInputElement,
    ) {
      picked.push(this.getAttribute('aria-label') ?? '');
    });
    button.focus();
    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    expect(picked).toEqual(['Add files', 'Add files']);
    await user.click(button);
    expect(picked).toHaveLength(3);
    // The line under it is part of the zone's title too.
    await user.click(screen.getByText('Drop here, paste or choose'));
    expect(picked).toHaveLength(4);
    // So is the icon.
    await user.click(addMore().querySelector('.ic')!);
    expect(picked).toHaveLength(5);
    fireEvent.paste(button, { clipboardData: transferOf([], 'hello') });
    expect(engine.addItems).toHaveBeenCalledWith(OWNER_CLIPBOARD_ID, [
      { kind: 'text', text: 'hello' },
    ]);
  });

  test('Add more says how large a file may be, once the stream has', () => {
    const limits = create(Event_LimitsSchema, {
      maxItemSize: 10n * 1024n ** 2n,
    });
    renderCards([ownerClipboard()], { limits });
    expect(
      screen.getByRole('button', { name: 'Add more' }),
    ).toHaveAccessibleDescription(
      'Drop here, paste or choose · up to 10 MB per file',
    );
    cleanup();
    setPhone();
    renderCards([ownerClipboard()], { limits });
    expect(
      screen.getByRole('button', { name: 'Add more' }),
    ).toHaveAccessibleDescription('Up to 10 MB per file');
  });

  describe('on a phone', () => {
    const openMenu = async (user: UserEvent) => {
      await user.click(addMore());
      return screen.findByRole('menu', { name: 'Add more' });
    };
    const choose = async (user: UserEvent, name: string) =>
      user.click(within(await openMenu(user)).getByRole('menuitem', { name }));

    test('a tap anywhere on the zone opens a menu of everything it takes, in place of the buttons', async () => {
      setPhone();
      const { user } = renderCards([ownerClipboard()]);
      const picker = vi.spyOn(HTMLInputElement.prototype, 'click');
      expect(within(addMore() as HTMLElement).queryByTitle('Files')).toBeNull();
      const menu = await openMenu(user);
      expect(
        within(menu)
          .getAllByRole('menuitem')
          .map((item) => item.textContent),
      ).toEqual(['Choose files', 'Paste clipboard', 'Text', 'Secret']);
      expect(picker).not.toHaveBeenCalled();
    });

    test('Enter on the title opens the menu, and it says so', async () => {
      setPhone();
      const { user } = renderCards([ownerClipboard()]);
      const button = screen.getByRole('button', { name: 'Add more' });
      expect(button).toHaveAttribute('aria-haspopup', 'menu');
      expect(button).toHaveAttribute('aria-expanded', 'false');
      button.focus();
      await user.keyboard('{Enter}');
      expect(await screen.findByRole('menu')).toBeVisible();
      expect(button).toHaveAttribute('aria-expanded', 'true');
    });

    test('Choose files opens the file picker and closes the menu', async () => {
      setPhone();
      const { engine, user } = renderCards([ownerClipboard()]);
      const picker = vi
        .spyOn(HTMLInputElement.prototype, 'click')
        .mockImplementation(() => {});
      await choose(user, 'Choose files');
      expect(picker).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      await user.upload(screen.getByLabelText('Add files'), [pdf]);
      expect(engine.addItems).toHaveBeenCalledExactlyOnceWith(
        OWNER_CLIPBOARD_ID,
        [{ kind: 'file', file: pdf }],
      );
    });

    test('Paste clipboard adds what the system clipboard holds', async () => {
      setPhone();
      const { engine, user } = renderCards([ownerClipboard()]);
      setSystemClipboard({ readText: vi.fn(async () => 'copied') });
      await choose(user, 'Paste clipboard');
      await waitFor(() =>
        expect(engine.addItems).toHaveBeenCalledWith(OWNER_CLIPBOARD_ID, [
          { kind: 'text', text: 'copied' },
        ]),
      );
    });

    test.each([
      ['Text', 'Send text', 'text'],
      ['Secret', 'Send a secret', 'secret'],
    ] as const)(
      '%s opens its pop-up, ready to type in, and sends to this clipboard',
      async (name, dialogName, kind) => {
        setPhone();
        const { engine, user } = renderCards([ownerClipboard()]);
        await choose(user, name);
        const dialog = await screen.findByRole('dialog', { name: dialogName });
        await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
        expect(within(dialog).getByLabelText(name)).toHaveFocus();
        await user.keyboard('hello');
        await user.click(within(dialog).getByRole('button', { name: 'Send' }));
        expect(engine.addItems).toHaveBeenCalledExactlyOnceWith(
          OWNER_CLIPBOARD_ID,
          [{ kind, text: 'hello' }],
        );
      },
    );

    test.each([
      [
        'a phone, with no shortcut to press, points to Text',
        setPhone,
        "Couldn't read your clipboard. Choose Text and paste it there.",
      ],
      [
        'a narrow desktop window points to the shortcut',
        setNarrowWindow,
        "Couldn't read your clipboard. Press Ctrl+V instead.",
      ],
    ])('a system clipboard it may not read: %s', async (_, screenOf, says) => {
      screenOf();
      const { user } = renderCards([ownerClipboard()]);
      setSystemClipboard({
        readText: vi.fn(async () => Promise.reject(new Error('Denied.'))),
      });
      await choose(user, 'Paste clipboard');
      expect(
        await within(cardOf(OWNER_CLIPBOARD_ID)).findByRole('alert'),
      ).toHaveTextContent(says);
    });
  });

  test('the newest message shows: a refusal after a read error replaces it', async () => {
    const { engine, user } = renderCards([ownerClipboard()]);
    const card = cardOf(OWNER_CLIPBOARD_ID);
    setSystemClipboard({
      readText: vi.fn(async () => Promise.reject(new Error('Denied.'))),
    });
    await user.click(within(card).getByTitle('Paste clipboard'));
    expect(await within(card).findByRole('alert')).toHaveTextContent(
      "Couldn't read your clipboard.",
    );
    engine.addItems.mockRejectedValueOnce(rateLimited());
    fireEvent.drop(addMore(), { dataTransfer: transferOf([pdf]) });
    await waitFor(() =>
      expect(within(card).getByRole('alert')).toHaveTextContent(BUSY),
    );
    expect(within(card).getAllByRole('alert')).toHaveLength(1);
  });

  test('a read error goes once something is added, whichever way', async () => {
    const { user } = renderCards([ownerClipboard()]);
    const card = cardOf(OWNER_CLIPBOARD_ID);
    setSystemClipboard({ readText: vi.fn(async () => '') });
    await user.click(within(card).getByTitle('Paste clipboard'));
    expect(await within(card).findByRole('alert')).toHaveTextContent(
      'Your clipboard is empty.',
    );
    // ⌘V on the card, through the page's handler.
    fireEvent.paste(addMore(), { clipboardData: transferOf([], 'hello') });
    await waitFor(() => expect(within(card).queryByRole('alert')).toBeNull());
  });

  test.each([
    ['Text', 'Send text', 'textbox'],
    ['Secret', 'Send a secret', 'Secret'],
  ])(
    'a %s sent clears an earlier refusal under the zone',
    async (title, dialogName, field) => {
      const { engine, user } = renderCards([ownerClipboard()]);
      const card = cardOf(OWNER_CLIPBOARD_ID);
      engine.addItems.mockRejectedValueOnce(rateLimited());
      fireEvent.drop(addMore(), { dataTransfer: transferOf([pdf]) });
      expect(await within(card).findByRole('alert')).toHaveTextContent(BUSY);
      await user.click(within(card).getByTitle(title));
      const dialog = await screen.findByRole('dialog', { name: dialogName });
      const input =
        field === 'textbox'
          ? within(dialog).getByRole('textbox')
          : within(dialog).getByLabelText(field);
      await user.type(input, 'hello');
      await user.click(within(dialog).getByRole('button', { name: 'Send' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(within(card).queryByRole('alert')).toBeNull();
    },
  );

  test('an add refused before any item exists says why on the card', async () => {
    const { engine, user } = renderCards([ownerClipboard()]);
    const card = cardOf(OWNER_CLIPBOARD_ID);
    engine.addItems.mockRejectedValueOnce(rateLimited());
    await user.upload(within(card).getByLabelText('Add files'), [pdf]);
    expect(await within(card).findByRole('alert')).toHaveTextContent(BUSY);

    // A drop over the card goes through the page's handler: the same.
    engine.addItems.mockRejectedValueOnce(
      new Error('This clipboard is not open.'),
    );
    fireEvent.drop(addMore(), { dataTransfer: transferOf([pdf]) });
    await waitFor(() =>
      expect(within(card).getByRole('alert')).toHaveTextContent(
        "Couldn't add this. Try again.",
      ),
    );

    engine.addItems.mockRejectedValueOnce(
      new ConnectError('Login.', Code.PermissionDenied, undefined, [
        {
          desc: AccessErrorSchema,
          value: { reason: AccessError_Reason.LOGIN_REQUIRED },
        },
      ]),
    );
    fireEvent.paste(addMore(), { clipboardData: transferOf([], 'hi') });
    await waitFor(() =>
      expect(within(card).getByRole('alert')).toHaveTextContent(
        CREATE_DISABLED,
      ),
    );

    // One that goes through clears it.
    await user.upload(within(card).getByLabelText('Add files'), [pdf]);
    await waitFor(() => expect(within(card).queryByRole('alert')).toBeNull());
  });

  test('a refused text says why in its pop-up, which stays open', async () => {
    const { engine, user } = renderCards([ownerClipboard()]);
    engine.addItems.mockRejectedValueOnce(rateLimited());
    await user.click(within(cardOf(OWNER_CLIPBOARD_ID)).getByTitle('Text'));
    const text = await screen.findByRole('dialog', { name: 'Send text' });
    await user.type(within(text).getByRole('textbox'), 'hello');
    await user.click(within(text).getByRole('button', { name: 'Send' }));
    expect(await within(text).findByText(BUSY)).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Send text' })).toBeVisible();
  });

  test('Files, Text and Secret add to this clipboard', async () => {
    const { engine, user } = renderCards([ownerClipboard()]);
    const card = cardOf(OWNER_CLIPBOARD_ID);
    await user.upload(within(card).getByLabelText('Add files'), [pdf]);
    expect(engine.addItems).toHaveBeenCalledWith(OWNER_CLIPBOARD_ID, [
      { kind: 'file', file: pdf },
    ]);

    await user.click(within(card).getByTitle('Text'));
    const text = await screen.findByRole('dialog', { name: 'Send text' });
    await user.type(within(text).getByRole('textbox'), 'hello');
    await user.click(within(text).getByRole('button', { name: 'Send' }));
    expect(engine.addItems).toHaveBeenLastCalledWith(OWNER_CLIPBOARD_ID, [
      { kind: 'text', text: 'hello' },
    ]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await user.click(within(card).getByTitle('Secret'));
    const secret = await screen.findByRole('dialog', { name: 'Send a secret' });
    await user.type(within(secret).getByLabelText('Secret'), 'hunter2');
    await user.click(within(secret).getByRole('button', { name: 'Send' }));
    expect(engine.addItems).toHaveBeenLastCalledWith(OWNER_CLIPBOARD_ID, [
      { kind: 'secret', text: 'hunter2' },
    ]);
    expect(engine.startClipboard).not.toHaveBeenCalled();
  });

  test('Paste clipboard adds what the system clipboard holds', async () => {
    const { engine, user } = renderCards([ownerClipboard()]);
    setSystemClipboard({ readText: vi.fn(async () => 'from the clipboard') });
    await user.click(
      within(cardOf(OWNER_CLIPBOARD_ID)).getByTitle('Paste clipboard'),
    );
    await waitFor(() =>
      expect(engine.addItems).toHaveBeenCalledWith(OWNER_CLIPBOARD_ID, [
        { kind: 'text', text: 'from the clipboard' },
      ]),
    );
  });

  test('creation disabled: the message in its place, and no drop target', () => {
    renderCards([ownerClipboard()], {
      createDisabled: true,
      loginAvailable: true,
    });
    const card = cardOf(OWNER_CLIPBOARD_ID);
    expect(card).not.toHaveAttribute('data-drop-clipboard');
    expect(
      within(card).queryByRole('heading', { name: 'Add more' }),
    ).toBeNull();
    expect(within(card).getByText(CREATE_DISABLED)).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Log in' })).toBeEnabled();
  });
});
