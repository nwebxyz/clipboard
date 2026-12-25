// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { DEVICE_NAME_MAX_LENGTH, HOUR, MINUTE } from '@clipboard/config';
import {
  AccessError_Reason,
  AccessErrorSchema,
  ClipboardError_Reason,
  ClipboardErrorSchema,
  DeviceInfo_Client,
  DeviceInfo_Os,
  DeviceInfo_Type,
  Member_Status,
  Tier,
  DeviceInfoSchema,
} from '@clipboard/proto-gen';
import { Code, ConnectError } from '@connectrpc/connect';
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test } from 'vitest';
import type { EngineState } from '../../client/types';
import { AppProviders } from '../App';
import { EngineProvider } from '../EngineContext';
import { formatAgo } from '../format';
import { Header } from '../layout/Header';
import { createFakeEngine, SELF_DEVICE_ID } from '../testing/fakeEngine';
import {
  accountClipboard,
  accountDevice,
  MEMBER_CLIPBOARD_ID,
  memberClipboard,
  memberView,
  nearbyDevice,
  OWNER_CLIPBOARD_ID,
  ownerClipboard,
  selfMember,
} from '../testing/fixtures';
import { deferred, limitsOf, rateLimited } from '../testing/renderStart';
import { Devices } from './Devices';
import { LoginError } from '../../client/login';

/*
 * "On this network" and "My devices" (apps/web/CLAUDE.md; docs/devices.md):
 * this device and the devices around it, the account's own devices, Rename,
 * Invite, Manage with Remove, and logging in and out.
 */

afterEach(cleanup);

const BUSY = 'Too busy right now. Try again in a moment.';
const SAM = { id: 'user-sam', name: 'Sam', tier: Tier.FREE };

const KIWI = nearbyDevice();
const PLUM = nearbyDevice({
  id: 'device-plum',
  info: {
    name: 'Plum',
    type: DeviceInfo_Type.MOBILE,
    os: DeviceInfo_Os.ANDROID,
    client: DeviceInfo_Client.CHROME,
  },
});
const IPHONE = accountDevice();
const MACBOOK = accountDevice({
  id: 'device-work',
  info: {
    name: 'Work MacBook',
    type: DeviceInfo_Type.DESKTOP,
    os: DeviceInfo_Os.MACOS,
    client: DeviceInfo_Client.SAFARI,
  },
  online: false,
  lastSeenAt: timestampFromMs(Date.now() - 2 * HOUR - 5 * MINUTE),
});
/** This device as "My devices" lists it once registered. */
const MANGO = accountDevice({
  id: SELF_DEVICE_ID,
  info: {
    name: 'Mango',
    type: DeviceInfo_Type.DESKTOP,
    os: DeviceInfo_Os.MACOS,
    client: DeviceInfo_Client.CHROME,
  },
});

/** Signed in as Sam, with the account's devices listed. */
const SIGNED_IN: Partial<EngineState> = {
  loginAvailable: true,
  user: SAM,
  myDevices: [MANGO, IPHONE, MACBOOK],
};

function renderDevices(state: Partial<EngineState> = {}) {
  const engine = createFakeEngine(state);
  const user = userEvent.setup();
  render(
    <EngineProvider engine={engine}>
      <AppProviders>
        <Header />
        <Devices />
      </AppProviders>
    </EngineProvider>,
  );
  return { engine, user };
}

/** A section's paper, by its heading. */
function sectionOf(name: string): HTMLElement {
  const paper = screen
    .getByRole('heading', { name })
    .closest<HTMLElement>('.paper');
  if (paper === null) {
    throw new Error(`no section ${name}`);
  }
  return paper;
}
const nearby = () => sectionOf('On this network');
const mine = () => sectionOf('My devices');

/** The device card whose name is `name`, inside `within`. */
function deviceOf(name: string, inside: HTMLElement = document.body) {
  const dn = within(inside).getByText(
    (_, el) => el?.classList.contains('dn') === true && el.textContent === name,
  );
  const card = dn.closest<HTMLElement>('.device');
  if (card === null) {
    throw new Error(`no device card ${name}`);
  }
  return card;
}

const names = (inside: HTMLElement) =>
  [...inside.querySelectorAll('.device .dn')].map((e) => e.textContent);

function clipboardError(reason: ClipboardError_Reason, code = Code.Unknown) {
  return new ConnectError('Refused.', code, undefined, [
    { desc: ClipboardErrorSchema, value: { reason } },
  ]);
}

const loginRequired = () =>
  new ConnectError('Log in.', Code.PermissionDenied, undefined, [
    {
      desc: AccessErrorSchema,
      value: { reason: AccessError_Reason.LOGIN_REQUIRED },
    },
  ]);

describe('On this network', () => {
  test('this device first, as "This device" with Rename; then the devices around it, each Online with Invite', () => {
    renderDevices({ nearby: [KIWI, PLUM] });
    expect(
      within(nearby()).getByText(
        'Devices on the same Wi-Fi or office network. Data still travels encrypted.',
      ),
    ).toBeVisible();
    expect(names(nearby())).toEqual(['Mango', 'Kiwi', 'Plum']);

    const self = deviceOf('Mango', nearby());
    expect(self).toHaveClass('self');
    expect(self).toHaveTextContent('macOS · Chrome');
    expect(within(self).getByText('This device')).toBeVisible();
    expect(
      within(self).getByRole('button', { name: 'Rename Mango' }),
    ).toHaveTextContent('Rename');
    expect(within(self).queryByRole('button', { name: /Invite/ })).toBeNull();

    for (const [name, kind] of [
      ['Kiwi', 'Windows · Edge'],
      ['Plum', 'Android · Chrome'],
    ] as const) {
      const card = deviceOf(name, nearby());
      expect(card).toHaveTextContent(kind);
      expect(card.querySelector('.status .online')).not.toBeNull();
      expect(within(card).getByText('Online')).toBeVisible();
      expect(
        within(card).getByRole('button', { name: `Invite ${name}` }),
      ).toHaveTextContent('Invite');
      expect(within(card).queryByRole('button', { name: /Rename/ })).toBeNull();
    }
  });

  test('nobody around: only this device', () => {
    renderDevices();
    expect(names(nearby())).toEqual(['Mango']);
  });

  test('this device before its name is read: no name in its place', () => {
    renderDevices({
      self: { deviceId: '', name: '', info: create(DeviceInfoSchema) },
    });
    expect(names(nearby())).toEqual(['\u00a0']);
  });

  test('with login off it fills the row: "My devices" is hidden', () => {
    renderDevices({ loginAvailable: false });
    expect(screen.queryByRole('heading', { name: 'My devices' })).toBeNull();
    expect(nearby()).toHaveStyle({ gridColumn: '1 / -1' });
  });
});

describe('Rename', () => {
  test('this device: the pop-up has its name, Save renames it through the engine and closes', async () => {
    const { engine, user } = renderDevices();
    await user.click(screen.getByRole('button', { name: 'Rename Mango' }));
    const dialog = screen.getByRole('dialog', { name: 'Rename Mango' });
    const field = within(dialog).getByRole('textbox', { name: 'Name' });
    expect(field).toHaveValue('Mango');
    await user.clear(field);
    await user.type(field, '  Studio Mac ');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(engine.renameDevice).toHaveBeenCalledWith(
      SELF_DEVICE_ID,
      'Studio Mac',
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('Enter saves too', async () => {
    const { engine, user } = renderDevices();
    await user.click(screen.getByRole('button', { name: 'Rename Mango' }));
    const field = screen.getByRole('textbox', { name: 'Name' });
    await user.clear(field);
    await user.type(field, 'Desk{Enter}');
    expect(engine.renameDevice).toHaveBeenCalledWith(SELF_DEVICE_ID, 'Desk');
  });

  test(`a name has 1 to ${DEVICE_NAME_MAX_LENGTH} characters: Save waits for one`, async () => {
    const { engine, user } = renderDevices();
    await user.click(screen.getByRole('button', { name: 'Rename Mango' }));
    const dialog = screen.getByRole('dialog');
    const field = within(dialog).getByRole('textbox', { name: 'Name' });
    const save = within(dialog).getByRole('button', { name: 'Save' });

    await user.clear(field);
    await user.type(field, '   ');
    expect(save).toBeDisabled();

    await user.clear(field);
    await user.type(field, 'a'.repeat(DEVICE_NAME_MAX_LENGTH + 1));
    expect(save).toBeDisabled();
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      `A name has 1 to ${DEVICE_NAME_MAX_LENGTH} characters.`,
    );
    expect(field).toHaveAttribute('aria-invalid', 'true');

    // Characters, not UTF-16 units: the longest name of emoji is fine.
    await user.clear(field);
    await user.type(field, '🍋'.repeat(DEVICE_NAME_MAX_LENGTH));
    expect(save).toBeEnabled();
    expect(within(dialog).queryByRole('alert')).toBeNull();
    expect(engine.renameDevice).not.toHaveBeenCalled();
  });

  test('the same name again: closes, nothing to save', async () => {
    const { engine, user } = renderDevices();
    await user.click(screen.getByRole('button', { name: 'Rename Mango' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(engine.renameDevice).not.toHaveBeenCalled();
  });

  test('a rename that fails says so in the pop-up, which stays open; rate limited, the busy message', async () => {
    const { engine, user } = renderDevices();
    engine.renameDevice
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(rateLimited());
    await user.click(screen.getByRole('button', { name: 'Rename Mango' }));
    const dialog = screen.getByRole('dialog');
    const field = within(dialog).getByRole('textbox', { name: 'Name' });
    await user.clear(field);
    await user.type(field, 'Desk');
    const save = within(dialog).getByRole('button', { name: 'Save' });
    await user.click(save);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      "Couldn't rename Mango. Try again.",
    );
    expect(field).toHaveValue('Desk');
    await user.click(save);
    await waitFor(() =>
      expect(within(dialog).getByRole('alert')).toHaveTextContent(BUSY),
    );
    expect(save).toBeEnabled();
    expect(engine.renameDevice).toHaveBeenCalledTimes(2);
  });

  test('one call at a time: Save waits while a rename is on its way', async () => {
    const { engine, user } = renderDevices();
    const call = deferred();
    engine.renameDevice.mockReturnValueOnce(call.promise);
    await user.click(screen.getByRole('button', { name: 'Rename Mango' }));
    const field = screen.getByRole('textbox', { name: 'Name' });
    await user.clear(field);
    await user.type(field, 'Desk');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    call.resolve();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(engine.renameDevice).toHaveBeenCalledTimes(1);
  });
});

describe('Invite', () => {
  test('anonymous, in no clipboard: Invite starts a new clipboard with it', async () => {
    const { engine, user } = renderDevices({ nearby: [KIWI] });
    await user.click(screen.getByRole('button', { name: 'Invite Kiwi' }));
    expect(engine.invite).toHaveBeenCalledWith('device-kiwi', 'new');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  test('anonymous, owning a clipboard: Invite invites it there, with no menu', async () => {
    const { engine, user } = renderDevices({
      nearby: [KIWI],
      clipboards: [ownerClipboard(), memberClipboard()],
    });
    await user.click(screen.getByRole('button', { name: 'Invite Kiwi' }));
    expect(engine.invite).toHaveBeenCalledWith(
      'device-kiwi',
      OWNER_CLIPBOARD_ID,
    );
    expect(screen.queryByRole('menu')).toBeNull();
  });

  test('anonymous and in a clipboard at the limit: the one-clipboard pop-up first', async () => {
    const { engine, user } = renderDevices({
      nearby: [KIWI],
      limits: limitsOf(1),
      clipboards: [memberClipboard()],
    });
    await user.click(screen.getByRole('button', { name: 'Invite Kiwi' }));
    const popup = await screen.findByRole('dialog', {
      name: "You're already in a clipboard",
    });
    expect(engine.invite).not.toHaveBeenCalled();
    await user.click(within(popup).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(engine.invite).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Invite Kiwi' }));
    await user.click(
      await screen.findByRole('button', {
        name: 'Leave R8F-2ZD and continue',
      }),
    );
    expect(engine.leave).toHaveBeenCalledWith(MEMBER_CLIPBOARD_ID);
    await waitFor(() =>
      expect(engine.invite).toHaveBeenCalledWith('device-kiwi', 'new'),
    );
  });

  test('two quick anonymous invites: the second goes to the clipboard the first started, once it is in', async () => {
    const { engine, user } = renderDevices({
      nearby: [KIWI, PLUM],
      limits: limitsOf(1),
    });
    const first = deferred();
    engine.invite.mockReturnValueOnce(first.promise);
    await user.click(screen.getByRole('button', { name: 'Invite Kiwi' }));
    expect(engine.invite).toHaveBeenCalledWith('device-kiwi', 'new');
    await user.click(screen.getByRole('button', { name: 'Invite Plum' }));
    expect(engine.invite).toHaveBeenCalledTimes(1);

    act(() => engine.set({ clipboards: [ownerClipboard()] }));
    await act(async () => first.resolve());
    await waitFor(() =>
      expect(engine.invite).toHaveBeenLastCalledWith(
        'device-plum',
        OWNER_CLIPBOARD_ID,
      ),
    );
    expect(engine.invite).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('two quick anonymous invites, the first failing: the second starts its own clipboard', async () => {
    const { engine, user } = renderDevices({
      nearby: [KIWI, PLUM],
      limits: limitsOf(1),
    });
    const first = deferred();
    engine.invite.mockReturnValueOnce(first.promise);
    await user.click(screen.getByRole('button', { name: 'Invite Kiwi' }));
    await user.click(screen.getByRole('button', { name: 'Invite Plum' }));
    await act(async () => first.reject(new Error('offline')));
    await waitFor(() =>
      expect(engine.invite).toHaveBeenLastCalledWith('device-plum', 'new'),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('three quick anonymous invites, the first failing: the third goes to the clipboard the second started, with no pop-up', async () => {
    const LIME = nearbyDevice({ id: 'device-lime', info: { name: 'Lime' } });
    const { engine, user } = renderDevices({
      nearby: [KIWI, PLUM, LIME],
      limits: limitsOf(1),
    });
    const first = deferred();
    const second = deferred();
    engine.invite
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    await user.click(screen.getByRole('button', { name: 'Invite Kiwi' }));
    await user.click(screen.getByRole('button', { name: 'Invite Plum' }));
    await user.click(screen.getByRole('button', { name: 'Invite Lime' }));
    expect(engine.invite).toHaveBeenCalledTimes(1);

    await act(async () => first.reject(new Error('offline')));
    await waitFor(() =>
      expect(engine.invite).toHaveBeenLastCalledWith('device-plum', 'new'),
    );
    expect(engine.invite).toHaveBeenCalledTimes(2);

    act(() => engine.set({ clipboards: [ownerClipboard()] }));
    await act(async () => second.resolve());
    await waitFor(() =>
      expect(engine.invite).toHaveBeenLastCalledWith(
        'device-lime',
        OWNER_CLIPBOARD_ID,
      ),
    );
    expect(engine.invite).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('anonymous creation off: its card says so with Log in, which logs in', async () => {
    const { engine, user } = renderDevices({
      loginAvailable: true,
      nearby: [KIWI],
    });
    engine.invite.mockRejectedValueOnce(loginRequired());
    await user.click(screen.getByRole('button', { name: 'Invite Kiwi' }));
    const alert = await within(deviceOf('Kiwi')).findByRole('alert');
    expect(alert).toHaveTextContent(
      'Anonymous sharing is temporarily unavailable. Log in to continue.',
    );
    await user.click(within(alert).getByRole('button', { name: 'Log in' }));
    expect(engine.login).toHaveBeenCalledTimes(1);
  });

  test('anonymous creation off with login off: the message, no Log in', async () => {
    const { engine, user } = renderDevices({ nearby: [KIWI] });
    engine.invite.mockRejectedValueOnce(loginRequired());
    await user.click(screen.getByRole('button', { name: 'Invite Kiwi' }));
    const alert = await within(deviceOf('Kiwi')).findByRole('alert');
    expect(alert).toHaveTextContent(
      'Anonymous sharing is temporarily unavailable. Log in to continue.',
    );
    expect(within(alert).queryByRole('button')).toBeNull();
  });

  test('signed in: a menu of the clipboards this device owns, plus "+ New clipboard"', async () => {
    const second = ownerClipboard({
      clipboard: { id: 'clipboard-c6n5tb', code: 'C6N5TB' },
    });
    const { engine, user } = renderDevices({
      ...SIGNED_IN,
      nearby: [KIWI],
      clipboards: [
        ownerClipboard(),
        second,
        memberClipboard(),
        accountClipboard(),
      ],
    });
    const invite = screen.getByRole('button', { name: 'Invite Kiwi' });
    expect(invite).toHaveAttribute('aria-haspopup', 'menu');
    await user.click(invite);
    const menu = screen.getByRole('menu', { name: 'Invite Kiwi to' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((i) => i.textContent),
    ).toEqual(['Clipboard 7Q4-KX9', 'Clipboard C6N-5TB', '+ New clipboard']);
    expect(engine.invite).not.toHaveBeenCalled();

    await user.click(
      within(menu).getByRole('menuitem', { name: 'Clipboard C6N-5TB' }),
    );
    expect(engine.invite).toHaveBeenCalledWith(
      'device-kiwi',
      'clipboard-c6n5tb',
    );
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());

    await user.click(invite);
    await user.click(screen.getByRole('menuitem', { name: '+ New clipboard' }));
    expect(engine.invite).toHaveBeenLastCalledWith('device-kiwi', 'new');
  });

  test('signed in with no clipboard: the menu has "+ New clipboard"', async () => {
    const { engine, user } = renderDevices({ ...SIGNED_IN, nearby: [KIWI] });
    await user.click(screen.getByRole('button', { name: 'Invite Kiwi' }));
    const menu = screen.getByRole('menu');
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(1);
    await user.click(
      within(menu).getByRole('menuitem', { name: '+ New clipboard' }),
    );
    expect(engine.invite).toHaveBeenCalledWith('device-kiwi', 'new');
  });

  test('rate limited: the busy message on its card, and Invite stays usable', async () => {
    const { engine, user } = renderDevices({ nearby: [KIWI, PLUM] });
    engine.invite.mockRejectedValueOnce(rateLimited());
    const invite = screen.getByRole('button', { name: 'Invite Kiwi' });
    await user.click(invite);
    expect(
      await within(deviceOf('Kiwi')).findByRole('alert'),
    ).toHaveTextContent(BUSY);
    expect(within(deviceOf('Plum')).queryByRole('alert')).toBeNull();
    expect(invite).toBeEnabled();
    await user.click(invite);
    expect(engine.invite).toHaveBeenCalledTimes(2);
    await waitFor(() =>
      expect(within(deviceOf('Kiwi')).queryByRole('alert')).toBeNull(),
    );
  });

  test.each<[string, () => unknown, string]>([
    [
      'any failure',
      () => new Error('offline'),
      "Couldn't invite this device. Try again.",
    ],
    [
      'a full clipboard',
      () => clipboardError(ClipboardError_Reason.FULL, Code.ResourceExhausted),
      'This clipboard is full',
    ],
    [
      'the clipboard limit',
      () =>
        clipboardError(
          ClipboardError_Reason.CLIPBOARD_LIMIT,
          Code.ResourceExhausted,
        ),
      "You're already in a clipboard.",
    ],
  ])('%s: says why on its card', async (_, error, text) => {
    const { engine, user } = renderDevices({ nearby: [KIWI] });
    engine.invite.mockRejectedValueOnce(error());
    await user.click(screen.getByRole('button', { name: 'Invite Kiwi' }));
    expect(
      await within(deviceOf('Kiwi')).findByRole('alert'),
    ).toHaveTextContent(text);
  });

  test('no longer on this network: nothing to say, the engine takes it off the list', async () => {
    const { engine, user } = renderDevices({ nearby: [KIWI] });
    engine.invite.mockRejectedValueOnce(
      clipboardError(
        ClipboardError_Reason.NOT_ON_NETWORK,
        Code.FailedPrecondition,
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Invite Kiwi' }));
    await waitFor(() => expect(engine.invite).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Invite Kiwi' })).toBeEnabled(),
    );
    expect(within(deviceOf('Kiwi')).queryByRole('alert')).toBeNull();
  });

  test('one invite at a time per device', async () => {
    const { engine, user } = renderDevices({ nearby: [KIWI] });
    const call = deferred();
    engine.invite.mockReturnValueOnce(call.promise);
    const invite = screen.getByRole('button', { name: 'Invite Kiwi' });
    await user.click(invite);
    expect(invite).toBeDisabled();
    call.resolve();
    await waitFor(() => expect(invite).toBeEnabled());
    expect(engine.invite).toHaveBeenCalledTimes(1);
  });
});

describe('My devices', () => {
  test('signed in: the account’s other devices with their status and Rename; not this one', () => {
    renderDevices(SIGNED_IN);
    expect(
      within(mine()).getByText(
        'Your devices, wherever they are. They join your clipboards on their own.',
      ),
    ).toBeVisible();
    expect(names(mine())).toEqual(["Sam's iPhone", 'Work MacBook']);

    const iphone = deviceOf("Sam's iPhone", mine());
    expect(iphone).toHaveTextContent('iOS · app');
    expect(iphone.querySelector('.status .online')).not.toBeNull();
    expect(within(iphone).getByText('Online')).toBeVisible();
    expect(
      within(iphone).getByRole('button', { name: "Rename Sam's iPhone" }),
    ).toBeVisible();

    const macbook = deviceOf('Work MacBook', mine());
    expect(macbook).toHaveTextContent('macOS · Safari');
    expect(macbook.querySelector('.status .offline')).not.toBeNull();
    expect(within(macbook).getByText('Last seen 2 h ago')).toBeVisible();

    // No Add, no Invite: they join the account's clipboards on their own.
    expect(
      within(mine()).queryByRole('button', { name: /Add|Invite/ }),
    ).toBeNull();
    expect(
      within(mine()).getByRole('button', { name: 'Manage' }),
    ).toBeVisible();
  });

  test('a device never seen online: "Offline"', () => {
    const never = accountDevice({
      id: 'device-tablet',
      info: { name: 'Tablet' },
      online: false,
    });
    renderDevices({ ...SIGNED_IN, myDevices: [MANGO, never] });
    expect(
      within(deviceOf('Tablet', mine())).getByText('Offline'),
    ).toBeVisible();
  });

  test('Rename saves the name through the engine', async () => {
    const { engine, user } = renderDevices(SIGNED_IN);
    await user.click(
      screen.getByRole('button', { name: "Rename Sam's iPhone" }),
    );
    const dialog = screen.getByRole('dialog', { name: "Rename Sam's iPhone" });
    const field = within(dialog).getByRole('textbox', { name: 'Name' });
    await user.clear(field);
    await user.type(field, "Sam's phone");
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(engine.renameDevice).toHaveBeenCalledWith(
      'device-iphone',
      "Sam's phone",
    );
  });

  test('signed in with no other device: says how they show up', () => {
    renderDevices({ ...SIGNED_IN, myDevices: [MANGO] });
    expect(names(mine())).toEqual([]);
    expect(
      within(mine()).getByText(
        'Log in on your other devices to see them here.',
      ),
    ).toBeVisible();
  });

  test('logged out: a "Log in" prompt in its place, which logs in in the pop-up', async () => {
    const { engine, user } = renderDevices({
      loginAvailable: true,
      myDevices: [],
    });
    expect(within(mine()).getByText('See all your devices here')).toBeVisible();
    expect(
      within(mine()).getByText(
        'Log in to send to your phone, laptop or work computer from anywhere.',
      ),
    ).toBeVisible();
    expect(within(mine()).queryByRole('button', { name: 'Manage' })).toBeNull();
    await user.click(within(mine()).getByRole('button', { name: 'Log in' }));
    expect(engine.login).toHaveBeenCalledTimes(1);
  });

  test('a login that doesn’t finish leaves the prompt as it was', async () => {
    const { engine, user } = renderDevices({ loginAvailable: true });
    engine.login.mockRejectedValueOnce(new LoginError('cancelled'));
    await user.click(within(mine()).getByRole('button', { name: 'Log in' }));
    expect(within(mine()).queryByRole('alert')).toBeNull();
    expect(
      within(mine()).getByRole('button', { name: 'Log in' }),
    ).toBeEnabled();
  });

  test('follows the engine: the list replaces the prompt once logged in', () => {
    const { engine } = renderDevices({ loginAvailable: true });
    expect(
      within(mine()).getByRole('button', { name: 'Log in' }),
    ).toBeVisible();
    act(() => engine.set({ user: SAM, myDevices: [MANGO, IPHONE] }));
    expect(within(mine()).queryByRole('button', { name: 'Log in' })).toBeNull();
    expect(names(mine())).toEqual(["Sam's iPhone"]);
  });

  test('login off: hidden entirely', () => {
    renderDevices({ loginAvailable: false, myDevices: [IPHONE] });
    expect(screen.queryByRole('heading', { name: 'My devices' })).toBeNull();
    expect(screen.queryByText("Sam's iPhone")).toBeNull();
    expect(screen.queryByRole('button', { name: 'Log in' })).toBeNull();
  });

  test('a logout that couldn’t take this device off the account says so', () => {
    renderDevices({
      loginAvailable: true,
      notRemoved: { deviceId: 'device-old', name: 'Mango' },
    });
    expect(within(mine()).getByRole('status')).toHaveTextContent(
      "Couldn't remove Mango from your account. Remove it from My devices on another device.",
    );
  });

  test('past the account’s device limit: says this device isn’t on it', () => {
    renderDevices({ ...SIGNED_IN, unregistered: 'device-limit' });
    expect(within(mine()).getByRole('status')).toHaveTextContent(
      "This device isn't in My devices: your account has as many devices as it can have.",
    );
  });
});

describe('Manage', () => {
  test('lists the account’s other devices with Remove; Remove asks first, then removes it', async () => {
    const { engine, user } = renderDevices(SIGNED_IN);
    await user.click(screen.getByRole('button', { name: 'Manage' }));
    const dialog = screen.getByRole('dialog', { name: 'Manage devices' });
    expect(names(dialog)).toEqual(["Sam's iPhone", 'Work MacBook']);
    expect(
      within(dialog).getAllByRole('button', { name: /^Remove / }),
    ).toHaveLength(2);

    await user.click(
      within(dialog).getByRole('button', { name: "Remove Sam's iPhone" }),
    );
    expect(
      within(dialog).getByRole('heading', { name: "Remove Sam's iPhone?" }),
    ).toBeVisible();
    expect(
      within(dialog).getByText(
        "Sam's iPhone leaves your account, and your other devices stop trusting it.",
      ),
    ).toBeVisible();
    expect(engine.removeDevice).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(engine.removeDevice).not.toHaveBeenCalled();
    expect(names(dialog)).toEqual(["Sam's iPhone", 'Work MacBook']);

    await user.click(
      within(dialog).getByRole('button', { name: 'Remove Work MacBook' }),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(engine.removeDevice).toHaveBeenCalledWith('device-work');
    act(() => engine.set({ myDevices: [MANGO, IPHONE] }));
    await waitFor(() => expect(names(dialog)).toEqual(["Sam's iPhone"]));

    await user.click(within(dialog).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('a removal that fails: "No longer trusted on this device. Still on your account."; rate limited, the busy message', async () => {
    const { engine, user } = renderDevices(SIGNED_IN);
    engine.removeDevice
      .mockRejectedValueOnce(new ConnectError('down', Code.Unavailable))
      .mockRejectedValueOnce(rateLimited());
    await user.click(screen.getByRole('button', { name: 'Manage' }));
    const dialog = screen.getByRole('dialog');
    await user.click(
      within(dialog).getByRole('button', { name: "Remove Sam's iPhone" }),
    );
    const remove = within(dialog).getByRole('button', { name: 'Remove' });
    await user.click(remove);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'No longer trusted on this device. Still on your account.',
    );
    expect(remove).toBeEnabled();
    await user.click(remove);
    await waitFor(() =>
      expect(within(dialog).getByRole('alert')).toHaveTextContent(BUSY),
    );
    expect(engine.removeDevice).toHaveBeenCalledTimes(2);
  });

  test('a failure shows only for the removal it was: asked again, it starts clean', async () => {
    const { engine, user } = renderDevices(SIGNED_IN);
    engine.removeDevice.mockRejectedValueOnce(new Error('down'));
    await user.click(screen.getByRole('button', { name: 'Manage' }));
    const dialog = screen.getByRole('dialog');
    await user.click(
      within(dialog).getByRole('button', { name: "Remove Sam's iPhone" }),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(await within(dialog).findByRole('alert')).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await user.click(
      within(dialog).getByRole('button', { name: 'Remove Work MacBook' }),
    );
    expect(within(dialog).queryByRole('alert')).toBeNull();
  });

  test('switching between the list and the question moves focus to its heading', async () => {
    const { user } = renderDevices(SIGNED_IN);
    await user.click(screen.getByRole('button', { name: 'Manage' }));
    const dialog = screen.getByRole('dialog');
    await user.click(
      within(dialog).getByRole('button', { name: "Remove Sam's iPhone" }),
    );
    await waitFor(() =>
      expect(
        within(dialog).getByRole('heading', { name: "Remove Sam's iPhone?" }),
      ).toHaveFocus(),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(
        within(dialog).getByRole('heading', { name: 'Manage devices' }),
      ).toHaveFocus(),
    );
  });

  test('the device leaves the account while its removal is asked about: back to the list, for good', async () => {
    const { engine, user } = renderDevices(SIGNED_IN);
    await user.click(screen.getByRole('button', { name: 'Manage' }));
    const dialog = screen.getByRole('dialog');
    await user.click(
      within(dialog).getByRole('button', { name: "Remove Sam's iPhone" }),
    );
    expect(
      within(dialog).getByRole('heading', { name: "Remove Sam's iPhone?" }),
    ).toBeVisible();

    act(() => engine.set({ myDevices: [MANGO, MACBOOK] }));
    expect(
      within(dialog).getByRole('heading', { name: 'Manage devices' }),
    ).toBeVisible();
    expect(names(dialog)).toEqual(['Work MacBook']);
    await waitFor(() =>
      expect(
        within(dialog).getByRole('heading', { name: 'Manage devices' }),
      ).toHaveFocus(),
    );

    // Back on the account later: the list stays, nothing asks again.
    act(() => engine.set({ myDevices: [MANGO, IPHONE, MACBOOK] }));
    expect(
      within(dialog).getByRole('heading', { name: 'Manage devices' }),
    ).toBeVisible();
    expect(engine.removeDevice).not.toHaveBeenCalled();
  });

  test('one removal at a time', async () => {
    const { engine, user } = renderDevices(SIGNED_IN);
    const call = deferred();
    engine.removeDevice.mockReturnValueOnce(call.promise);
    await user.click(screen.getByRole('button', { name: 'Manage' }));
    await user.click(
      screen.getByRole('button', { name: "Remove Sam's iPhone" }),
    );
    const remove = screen.getByRole('button', { name: 'Remove' });
    await user.click(remove);
    expect(remove).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    call.resolve();
    await waitFor(() =>
      expect(
        screen.getByRole('heading', { name: 'Manage devices' }),
      ).toBeVisible(),
    );
    expect(engine.removeDevice).toHaveBeenCalledTimes(1);
  });
});

describe('Log out', () => {
  test('the user’s chip opens a menu with Log out', async () => {
    const { user } = renderDevices(SIGNED_IN);
    const chip = within(screen.getByRole('banner')).getByRole('button', {
      name: 'Sam',
    });
    expect(chip).toHaveClass('user-chip');
    expect(chip).toHaveAttribute('aria-haspopup', 'menu');
    await user.click(chip);
    expect(
      within(screen.getByRole('menu')).getByRole('menuitem', {
        name: 'Log out',
      }),
    ).toBeVisible();
  });

  test('in no clipboard: logs out at once, without asking', async () => {
    const { engine, user } = renderDevices({
      ...SIGNED_IN,
      clipboards: [accountClipboard()],
    });
    await user.click(screen.getByRole('button', { name: 'Sam' }));
    await user.click(screen.getByRole('menuitem', { name: 'Log out' }));
    expect(engine.logout).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('in a clipboard: asks first, saying it leaves every clipboard; Cancel keeps everything', async () => {
    const { engine, user } = renderDevices({
      ...SIGNED_IN,
      clipboards: [ownerClipboard()],
    });
    await user.click(screen.getByRole('button', { name: 'Sam' }));
    await user.click(screen.getByRole('menuitem', { name: 'Log out' }));
    const dialog = await screen.findByRole('dialog', { name: 'Log out?' });
    expect(dialog).toHaveAccessibleDescription(
      "Logging out leaves every clipboard you're in.",
    );
    expect(engine.logout).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(engine.logout).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Sam' }));
    await user.click(screen.getByRole('menuitem', { name: 'Log out' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Log out',
      }),
    );
    expect(engine.logout).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('a member waiting to join counts as in a clipboard', async () => {
    const { engine, user } = renderDevices({
      ...SIGNED_IN,
      clipboards: [
        memberClipboard({
          members: [selfMember({ status: Member_Status.PENDING })],
          join: { phase: 'revealed', checkCode: 'K7Q2', how: 'code' },
        }),
      ],
    });
    await user.click(screen.getByRole('button', { name: 'Sam' }));
    await user.click(screen.getByRole('menuitem', { name: 'Log out' }));
    expect(
      await screen.findByRole('dialog', { name: 'Log out?' }),
    ).toBeVisible();
    expect(engine.logout).not.toHaveBeenCalled();
  });

  test('a logout that fails says so in the pop-up; Log out there tries again', async () => {
    const { engine, user } = renderDevices(SIGNED_IN);
    engine.logout.mockRejectedValueOnce(new Error('storage'));
    await user.click(screen.getByRole('button', { name: 'Sam' }));
    await user.click(screen.getByRole('menuitem', { name: 'Log out' }));
    const dialog = await screen.findByRole('dialog', { name: 'Log out?' });
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      "Couldn't log out. Try again.",
    );
    await user.click(within(dialog).getByRole('button', { name: 'Log out' }));
    expect(engine.logout).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('logged out, there is no chip and no Log out', () => {
    renderDevices({ loginAvailable: true });
    expect(screen.queryByRole('button', { name: 'Sam' })).toBeNull();
    expect(screen.queryByText('Log out')).toBeNull();
  });
});

describe('device cards never show which clipboards a device is in', () => {
  test('neither a member of this tab’s clipboard nor one of the account’s devices; the menu lists every clipboard this device owns', async () => {
    const owned = ownerClipboard({
      members: [
        memberView({
          member: { deviceId: 'device-kiwi', status: Member_Status.JOINED },
        }),
        memberView({
          member: {
            id: 'member-iphone',
            deviceId: 'device-iphone',
            status: Member_Status.JOINED,
          },
        }),
      ],
    });
    const { user } = renderDevices({
      ...SIGNED_IN,
      nearby: [KIWI],
      clipboards: [owned, accountClipboard()],
    });
    for (const card of document.querySelectorAll<HTMLElement>('.device')) {
      expect(card.textContent).not.toMatch(/7Q4|M2P|Clipboard|clipboard/);
      expect(card.querySelector('.sid')).toBeNull();
    }
    await user.click(screen.getByRole('button', { name: 'Invite Kiwi' }));
    expect(
      within(screen.getByRole('menu'))
        .getAllByRole('menuitem')
        .map((i) => i.textContent),
    ).toEqual(['Clipboard 7Q4-KX9', '+ New clipboard']);
  });
});

describe('formatAgo', () => {
  test.each<[number, string]>([
    [0, 'just now'],
    [59 * 1000, 'just now'],
    [MINUTE, '1 min ago'],
    [59 * MINUTE, '59 min ago'],
    [HOUR, '1 h ago'],
    [23 * HOUR + 59 * MINUTE, '23 h ago'],
    [24 * HOUR, '1 day ago'],
    [3 * 24 * HOUR + HOUR, '3 days ago'],
  ])('%d ms: %s', (ms, text) => {
    expect(formatAgo(ms)).toBe(text);
  });
});
