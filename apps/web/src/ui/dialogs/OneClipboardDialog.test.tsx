// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { create } from '@bufbuild/protobuf';
import {
  Clipboard_Viewer,
  Event_LimitsSchema,
  Member_Status,
  Member_Via,
  Tier,
} from '@clipboard/proto-gen';
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import type { EngineState } from '../../client/types';
import { useEngine } from '../EngineContext';
import { SELF_DEVICE_ID } from '../testing/fakeEngine';
import {
  joinView,
  MEMBER_CLIPBOARD_ID,
  memberClipboard,
  OWNER_CLIPBOARD_ID,
  ownerClipboard,
} from '../testing/fixtures';
import {
  limitsOf,
  rateLimited,
  renderStart,
  transferOf,
} from '../testing/renderStart';
import { useOneClipboard } from './OneClipboardProvider';
import { LoginError } from '../../client/login';

afterEach(cleanup);

const BUSY = 'Too busy right now. Try again in a moment.';
const TITLE = "You're already in a clipboard";
const SAM = { id: 'user-sam', name: 'Sam', tier: Tier.FREE };
const pdf = new File(['%PDF'], 'report.pdf', { type: 'application/pdf' });

/** Anonymous, with room for one clipboard, in `clipboards`. */
function inOne(
  clipboards: EngineState['clipboards'],
  more: Partial<EngineState> = {},
): Partial<EngineState> {
  return { limits: limitsOf(1), loginAvailable: true, clipboards, ...more };
}

/** An invite to this device, its check code shown, not accepted yet. */
const invite = () =>
  memberClipboard({
    clipboard: {
      id: 'clipboard-invite',
      code: 'M2P8RT',
      members: [
        {
          id: 'member-mango',
          deviceId: SELF_DEVICE_ID,
          via: Member_Via.INVITE,
          status: Member_Status.PENDING,
        },
      ],
    },
    join: joinView(),
  });

/** What an invite card does on Accept. */
function AcceptInvite({ id }: { id: string }) {
  const engine = useEngine();
  const withRoom = useOneClipboard();
  const accept = () => withRoom(() => engine.acceptInvite(id));
  return (
    <button type="button" onClick={() => void accept()}>
      Accept
    </button>
  );
}

const dropFile = () =>
  fireEvent.drop(document.body, { dataTransfer: transferOf([pdf]) });
const popUp = () => screen.findByRole('dialog', { name: TITLE });
/** The pop-up's explanation, as one string. */
const explanation = (dialog: HTMLElement) =>
  dialog.querySelector('p.sub')?.textContent;

describe('one clipboard at a time', () => {
  test('a drop while owning a clipboard asks first: Log in, Close and continue, Cancel', async () => {
    const { engine, user } = renderStart(inOne([ownerClipboard()]));
    dropFile();
    const dialog = await popUp();
    expect(explanation(dialog)).toBe(
      'Without an account you can be in one clipboard at a time. Log in to keep 7Q4-KX9 and start another, or close it to continue.',
    );
    expect(within(dialog).getByText('7Q4-KX9')).toHaveClass('sid');
    expect(dialog).toHaveAccessibleDescription(explanation(dialog) ?? '');
    const buttons = within(dialog).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual([
      'Log in',
      'Close 7Q4-KX9 and continue',
      'Cancel',
    ]);
    expect(buttons.map((b) => b.className)).toEqual([
      'btn btn-primary',
      'btn btn-outline',
      'btn btn-text',
    ]);
    expect(engine.startClipboard).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(engine.startClipboard).not.toHaveBeenCalled();
    expect(engine.close).not.toHaveBeenCalled();
    expect(engine.login).not.toHaveBeenCalled();
  });

  test('a drop whose every item is too large asks nothing and leaves nothing: it says why in the start area', async () => {
    const { engine } = renderStart(
      inOne([ownerClipboard()], {
        limits: create(Event_LimitsSchema, {
          maxClipboards: 1,
          maxItemSize: 1024n,
          loginMaxItemSize: 4096n,
        }),
      }),
    );
    const big = new File([new Uint8Array(2048)], 'big.bin');
    fireEvent.drop(document.body, { dataTransfer: transferOf([big]) });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'big.bin is 2 KB. Without a login, files can be up to 1 KB.',
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(engine.startClipboard).not.toHaveBeenCalled();
    expect(engine.close).not.toHaveBeenCalled();
    expect(engine.leave).not.toHaveBeenCalled();
  });

  test('Close and continue closes the clipboard, then starts the new one', async () => {
    const { engine, user } = renderStart(inOne([ownerClipboard()]));
    dropFile();
    const dialog = await popUp();
    await user.click(
      within(dialog).getByRole('button', {
        name: 'Close 7Q4-KX9 and continue',
      }),
    );
    await waitFor(() =>
      expect(engine.startClipboard).toHaveBeenCalledWith([
        { kind: 'file', file: pdf },
      ]),
    );
    expect(engine.close).toHaveBeenCalledWith(OWNER_CLIPBOARD_ID);
    expect(engine.close.mock.invocationCallOrder[0]).toBeLessThan(
      engine.startClipboard.mock.invocationCallOrder[0] ?? 0,
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('a paste on the page asks first', async () => {
    const { engine } = renderStart(inOne([ownerClipboard()]));
    fireEvent.paste(document.body, { clipboardData: transferOf([], 'note') });
    await popUp();
    expect(engine.startClipboard).not.toHaveBeenCalled();
  });

  test('Text while a member asks on Send; Cancel goes back to the text', async () => {
    const { engine, user } = renderStart(inOne([memberClipboard()]));
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await user.click(screen.getByRole('button', { name: 'Text' }));
    const text = await screen.findByRole('dialog', { name: 'Send text' });
    await user.type(within(text).getByRole('textbox'), 'hello');
    await user.click(within(text).getByRole('button', { name: 'Send' }));
    let dialog = await popUp();
    expect(explanation(dialog)).toBe(
      'Without an account you can be in one clipboard at a time. Log in to keep R8F-2ZD and start another, or leave it to continue.',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull(),
    );
    expect(within(text).getByRole('textbox')).toHaveValue('hello');
    expect(engine.startClipboard).not.toHaveBeenCalled();

    await user.click(within(text).getByRole('button', { name: 'Send' }));
    dialog = await popUp();
    await user.click(
      within(dialog).getByRole('button', {
        name: 'Leave R8F-2ZD and continue',
      }),
    );
    await waitFor(() =>
      expect(engine.startClipboard).toHaveBeenCalledWith([
        { kind: 'text', text: 'hello' },
      ]),
    );
    expect(engine.leave).toHaveBeenCalledWith(MEMBER_CLIPBOARD_ID);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('Join while in a clipboard asks first', async () => {
    const { engine, user } = renderStart(inOne([ownerClipboard()]));
    await user.click(screen.getByRole('button', { name: 'Receive' }));
    await user.type(
      screen.getByRole('textbox', { name: 'Clipboard code' }),
      'M2P-8RT',
    );
    await user.click(screen.getByRole('button', { name: 'Join' }));
    const dialog = await popUp();
    expect(engine.joinByCode).not.toHaveBeenCalled();
    await user.click(
      within(dialog).getByRole('button', {
        name: 'Close 7Q4-KX9 and continue',
      }),
    );
    await waitFor(() =>
      expect(engine.joinByCode).toHaveBeenCalledWith('M2P-8RT'),
    );
  });

  test('accepting an invite while in a clipboard asks first', async () => {
    const { engine, user } = renderStart(
      inOne([invite(), memberClipboard()]),
      <AcceptInvite id="clipboard-invite" />,
    );
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    const dialog = await popUp();
    expect(engine.acceptInvite).not.toHaveBeenCalled();
    // The invite itself doesn't count: only the member clipboard is offered.
    expect(
      within(dialog).queryByRole('button', { name: /M2P-8RT/ }),
    ).toBeNull();
    await user.click(
      within(dialog).getByRole('button', {
        name: 'Leave R8F-2ZD and continue',
      }),
    );
    await waitFor(() =>
      expect(engine.acceptInvite).toHaveBeenCalledWith('clipboard-invite'),
    );
    expect(engine.leave).toHaveBeenCalledWith(MEMBER_CLIPBOARD_ID);
  });

  test('an invite not accepted yet does not count', async () => {
    const { engine } = renderStart(inOne([invite()]));
    dropFile();
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('a code join still asking counts, and leaving it cancels the join', async () => {
    const waiting = memberClipboard({
      role: 'none',
      clipboard: {
        id: 'clipboard-waiting',
        code: 'M2P8RT',
        viewer: Clipboard_Viewer.NONE,
        members: [],
      },
      join: { phase: 'committing', how: 'code' },
    });
    const { engine, user } = renderStart(inOne([waiting]));
    dropFile();
    const dialog = await popUp();
    await user.click(
      within(dialog).getByRole('button', {
        name: 'Leave M2P-8RT and continue',
      }),
    );
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalled());
    expect(engine.cancelJoin).toHaveBeenCalledWith('clipboard-waiting');
    expect(engine.leave).not.toHaveBeenCalled();
  });

  test("a code that found nothing doesn't count", async () => {
    const failed = memberClipboard({
      role: 'none',
      clipboard: {
        id: 'code:M2P8RT',
        code: 'M2P8RT',
        viewer: Clipboard_Viewer.UNKNOWN,
        members: [],
      },
      join: { phase: 'ended', error: 'not-found', how: 'code' },
    });
    const { engine } = renderStart(inOne([failed]));
    dropFile();
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('Log in logs in, then carries on', async () => {
    const { engine, user } = renderStart(inOne([ownerClipboard()]));
    dropFile();
    const dialog = await popUp();
    await user.click(within(dialog).getByRole('button', { name: 'Log in' }));
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalled());
    expect(engine.login).toHaveBeenCalledTimes(1);
    expect(engine.close).not.toHaveBeenCalled();
  });

  test('with several ways to log in: their list opens over it, and the one chosen logs in and carries on', async () => {
    const { engine, user } = renderStart(
      inOne([ownerClipboard()], { loginProviders: ['google', 'github'] }),
    );
    dropFile();
    const dialog = await popUp();
    await user.click(within(dialog).getByRole('button', { name: 'Log in' }));
    const list = await screen.findByRole('dialog', { name: 'Log in' });
    expect(engine.login).not.toHaveBeenCalled();
    await user.click(
      within(list).getByRole('button', { name: 'Sign in with GitHub' }),
    );
    expect(engine.login).toHaveBeenCalledWith('github');
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalled());
    expect(engine.close).not.toHaveBeenCalled();
  });

  test('with the email login: the link page’s login carries on only once the engine has followed it (registered, the stream taken over)', async () => {
    const { engine, user } = renderStart(
      inOne([ownerClipboard()], { loginEmail: true }),
    );
    dropFile();
    const dialog = await popUp();
    await user.click(within(dialog).getByRole('button', { name: 'Log in' }));
    const list = await screen.findByRole('dialog', { name: 'Log in' });
    await user.type(
      within(list).getByRole('textbox', { name: 'Email address' }),
      'sam@example.com{Enter}',
    );
    await within(list).findByRole('status');
    // The link page logged in: shown at once, still being followed.
    await act(async () => engine.set({ user: SAM, followingLogin: true }));
    expect(engine.startClipboard).not.toHaveBeenCalled();
    await act(async () => engine.set({ followingLogin: false }));
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalled());
    expect(engine.login).not.toHaveBeenCalled();
    expect(engine.close).not.toHaveBeenCalled();
  });

  test('with several ways to log in, cancelling their list leaves this pop-up open', async () => {
    const { engine, user } = renderStart(
      inOne([ownerClipboard()], { loginProviders: ['google', 'github'] }),
    );
    dropFile();
    const dialog = await popUp();
    await user.click(within(dialog).getByRole('button', { name: 'Log in' }));
    const list = await screen.findByRole('dialog', { name: 'Log in' });
    await user.click(within(list).getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Log in' })).toBeNull(),
    );
    expect(await popUp()).toBeVisible();
    expect(
      within(await popUp()).getByRole('button', { name: 'Log in' }),
    ).toBeEnabled();
    expect(engine.login).not.toHaveBeenCalled();
    expect(engine.startClipboard).not.toHaveBeenCalled();
  });

  test('a login that did not finish leaves the pop-up open', async () => {
    const { engine, user } = renderStart(inOne([ownerClipboard()]));
    engine.login.mockRejectedValueOnce(new LoginError('cancelled'));
    dropFile();
    const dialog = await popUp();
    await user.click(within(dialog).getByRole('button', { name: 'Log in' }));
    expect(engine.login).toHaveBeenCalledTimes(1);
    expect(await popUp()).toBeVisible();
    expect(engine.startClipboard).not.toHaveBeenCalled();
  });

  test('with login off: no Log in, and nothing about accounts', async () => {
    const { engine } = renderStart(
      inOne([ownerClipboard()], { loginAvailable: false }),
    );
    dropFile();
    const dialog = await popUp();
    expect(explanation(dialog)).toBe(
      'You can be in one clipboard at a time. Close 7Q4-KX9 to continue.',
    );
    expect(within(dialog).queryByRole('button', { name: 'Log in' })).toBeNull();
    expect(engine.startClipboard).not.toHaveBeenCalled();
  });

  test('signed in: no pop-up', async () => {
    const { engine } = renderStart(inOne([ownerClipboard()], { user: SAM }));
    dropFile();
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('no clipboard limit from the stream: no pop-up', async () => {
    const { engine } = renderStart({
      clipboards: [ownerClipboard()],
      limits: null,
    });
    dropFile();
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('a rate-limited close says it is busy, stays open and usable, and starts nothing', async () => {
    const { engine, user } = renderStart(inOne([ownerClipboard()]));
    engine.close.mockRejectedValueOnce(rateLimited());
    dropFile();
    const dialog = await popUp();
    const close = within(dialog).getByRole('button', {
      name: 'Close 7Q4-KX9 and continue',
    });
    await user.click(close);
    expect(await within(dialog).findByText(BUSY)).toBeVisible();
    expect(close).toBeEnabled();
    expect(engine.startClipboard).not.toHaveBeenCalled();
    await user.click(close);
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalled());
    expect(engine.close).toHaveBeenCalledTimes(2);
  });

  test('a leave that fails otherwise: try again', async () => {
    const { engine, user } = renderStart(inOne([memberClipboard()]));
    engine.leave.mockRejectedValueOnce(new Error('offline'));
    dropFile();
    const dialog = await popUp();
    await user.click(
      within(dialog).getByRole('button', {
        name: 'Leave R8F-2ZD and continue',
      }),
    );
    expect(
      await within(dialog).findByText(
        "Couldn't leave this clipboard. Try again.",
      ),
    ).toBeVisible();
    expect(engine.startClipboard).not.toHaveBeenCalled();
  });

  test('a clipboard that went while the pop-up was open is not left again', async () => {
    const { engine, user } = renderStart(inOne([ownerClipboard()]));
    dropFile();
    const dialog = await popUp();
    act(() => engine.set({ clipboards: [] }));
    await user.click(
      within(dialog).getByRole('button', {
        name: 'Close 7Q4-KX9 and continue',
      }),
    );
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalled());
    expect(engine.close).not.toHaveBeenCalled();
  });

  test('the limit comes from the stream: with room for two, two clipboards ask', async () => {
    const { engine } = renderStart({
      limits: limitsOf(2),
      loginAvailable: true,
      clipboards: [ownerClipboard()],
    });
    dropFile();
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog')).toBeNull();

    act(() =>
      engine.set({ clipboards: [ownerClipboard(), memberClipboard()] }),
    );
    dropFile();
    const dialog = await screen.findByRole('dialog', {
      name: "You're already in 2 clipboards",
    });
    expect(explanation(dialog)).toBe(
      'Without an account you can be in 2 clipboards at a time. Log in to keep them and start another, or leave or close one to continue.',
    );
    expect(
      within(dialog)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([
      'Log in',
      'Close 7Q4-KX9 and continue',
      'Leave R8F-2ZD and continue',
      'Cancel',
    ]);
    expect(engine.startClipboard).toHaveBeenCalledTimes(1);
  });
});
