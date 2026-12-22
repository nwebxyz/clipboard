// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { Tier } from '@clipboard/proto-gen';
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
import { LoginError } from '../../client/login';
import type { EngineState } from '../../client/types';
import { App } from '../App';
import { EngineProvider } from '../EngineContext';
import { createFakeEngine } from '../testing/fakeEngine';

/*
 * Logging in from the page (docs/devices.md, "Logging in and out"): with
 * several ways to log in, a pop-up lists them; with one, or the demo's, its
 * window opens at once. A login that fails says why; one the person closed
 * says nothing. A login token the API refused says so above the clipboards.
 */

afterEach(cleanup);

const SAM = { id: 'sam', name: 'Sam', tier: Tier.UNKNOWN };
const REFUSED = 'Your login was refused. Log out, then log in again.';

function renderApp(state: Partial<EngineState>) {
  const engine = createFakeEngine({ loginAvailable: true, ...state });
  const user = userEvent.setup();
  render(
    <EngineProvider engine={engine}>
      <App />
    </EngineProvider>,
  );
  return { engine, user };
}

/** The header's Log in. */
const headerLogIn = () =>
  within(screen.getByRole('banner')).getByRole('button', { name: 'Log in' });

const chooser = () => screen.getByRole('dialog', { name: 'Log in' });
const noChooser = () => screen.queryByRole('dialog', { name: 'Log in' });

describe('Log in with one way to log in', () => {
  test('opens its window at once, in the click: no list', async () => {
    const { engine, user } = renderApp({ loginProviders: ['google'] });
    await user.click(headerLogIn());
    expect(engine.login).toHaveBeenCalledWith('google');
    expect(noChooser()).toBeNull();
  });

  test('the demo’s simulated login: straight to it', async () => {
    const { engine, user } = renderApp({ loginProviders: [] });
    await user.click(headerLogIn());
    expect(engine.login).toHaveBeenCalledWith(undefined);
    expect(noChooser()).toBeNull();
  });

  test('closed by the person: nothing to say', async () => {
    const { engine, user } = renderApp({ loginProviders: ['google'] });
    engine.login.mockRejectedValueOnce(new LoginError('cancelled'));
    await user.click(headerLogIn());
    expect(noChooser()).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('asked again while the first window is open: the first one’s failure says nothing over the second', async () => {
    const { engine, user } = renderApp({ loginProviders: ['google'] });
    let failFirst = () => {};
    engine.login
      .mockImplementationOnce(
        () =>
          new Promise<void>(
            (_, reject) => (failFirst = () => reject(new LoginError('failed'))),
          ),
      )
      .mockImplementationOnce(() => new Promise<void>(() => {}));
    await user.click(headerLogIn());
    await user.click(headerLogIn());
    expect(engine.login).toHaveBeenCalledTimes(2);
    await act(async () => failFirst());
    expect(noChooser()).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a blocked window: a pop-up says so, and its button tries again', async () => {
    const { engine, user } = renderApp({ loginProviders: ['google'] });
    engine.login.mockRejectedValueOnce(new LoginError('popup-blocked'));
    await user.click(headerLogIn());
    const dialog = await screen.findByRole('dialog', { name: 'Log in' });
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'Your browser blocked the login window. Allow pop-ups for this site, then try again.',
    );
    await user.click(
      within(dialog).getByRole('button', { name: 'Sign in with Google' }),
    );
    expect(engine.login).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(noChooser()).toBeNull());
  });
});

describe('Log in with several ways to log in', () => {
  test('lists them in order; the one chosen opens its window, and the list closes once logged in', async () => {
    const { engine, user } = renderApp({
      loginProviders: [
        'github',
        'google',
        'microsoft',
        'apple',
        'facebook',
        'twitter',
      ],
    });
    await user.click(headerLogIn());
    expect(engine.login).not.toHaveBeenCalled();
    const dialog = chooser();
    expect(
      within(dialog)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([
      'Sign in with GitHub',
      'Sign in with Google',
      'Sign in with Microsoft',
      'Sign in with Apple',
      'Sign in with Meta',
      'Sign in with Twitter',
      'Cancel',
    ]);
    // Each way to log in shows its provider's logo; Cancel has none.
    const buttons = within(dialog).getAllByRole('button');
    expect(buttons.map((b) => b.querySelector('svg') !== null)).toEqual([
      true,
      true,
      true,
      true,
      true,
      true,
      false,
    ]);
    await user.click(
      within(dialog).getByRole('button', { name: 'Sign in with Google' }),
    );
    expect(engine.login).toHaveBeenCalledWith('google');
    await waitFor(() => expect(noChooser()).toBeNull());
  });

  test('a window the person closed leaves the list open for another choice, with nothing to say', async () => {
    const { engine, user } = renderApp({
      loginProviders: ['google', 'github'],
    });
    engine.login.mockRejectedValueOnce(new LoginError('cancelled'));
    await user.click(headerLogIn());
    await user.click(
      within(chooser()).getByRole('button', { name: 'Sign in with Google' }),
    );
    await waitFor(() =>
      expect(
        within(chooser()).getByRole('button', { name: 'Sign in with GitHub' }),
      ).toBeEnabled(),
    );
    expect(within(chooser()).queryByRole('alert')).toBeNull();
    await user.click(
      within(chooser()).getByRole('button', { name: 'Sign in with GitHub' }),
    );
    expect(engine.login).toHaveBeenLastCalledWith('github');
  });

  test('an email that logs in another way says so', async () => {
    const { engine, user } = renderApp({
      loginProviders: ['google', 'github'],
    });
    engine.login.mockRejectedValueOnce(new LoginError('account-exists'));
    await user.click(headerLogIn());
    await user.click(
      within(chooser()).getByRole('button', { name: 'Sign in with GitHub' }),
    );
    expect(await within(chooser()).findByRole('alert')).toHaveTextContent(
      'This email already logs in another way. Log in that way instead.',
    );
  });

  test('any other failure: try again', async () => {
    const { engine, user } = renderApp({
      loginProviders: ['google', 'github'],
    });
    engine.login.mockRejectedValueOnce(new Error('offline'));
    await user.click(headerLogIn());
    await user.click(
      within(chooser()).getByRole('button', { name: 'Sign in with GitHub' }),
    );
    expect(await within(chooser()).findByRole('alert')).toHaveTextContent(
      "Couldn't log in. Try again.",
    );
  });

  test('logged in meanwhile, in another tab: the list closes', async () => {
    const { engine, user } = renderApp({
      loginProviders: ['google', 'github'],
    });
    await user.click(headerLogIn());
    expect(chooser()).toBeVisible();
    act(() => engine.set({ user: SAM }));
    await waitFor(() => expect(noChooser()).toBeNull());
    expect(engine.login).not.toHaveBeenCalled();
  });

  test('its own login stays open until the engine is done, though the user shows first', async () => {
    const { engine, user } = renderApp({
      loginProviders: ['google', 'github'],
    });
    let finish = () => {};
    engine.login.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    await user.click(headerLogIn());
    await user.click(
      within(chooser()).getByRole('button', { name: 'Sign in with Google' }),
    );
    act(() => engine.set({ user: SAM }));
    expect(chooser()).toBeVisible();
    await act(async () => finish());
    await waitFor(() => expect(noChooser()).toBeNull());
  });

  test('Cancel closes it, and nothing logs in', async () => {
    const { engine, user } = renderApp({
      loginProviders: ['google', 'github'],
    });
    await user.click(headerLogIn());
    await user.click(within(chooser()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(noChooser()).toBeNull());
    expect(engine.login).not.toHaveBeenCalled();
  });
});

describe('a login token the API refused', () => {
  test('says so above the clipboards, until the engine clears it', () => {
    const { engine } = renderApp({ user: SAM, loginRefused: true });
    expect(screen.getByRole('alert')).toHaveTextContent(REFUSED);
    act(() => engine.set({ loginRefused: false }));
    expect(screen.queryByText(REFUSED)).toBeNull();
  });

  test('says nothing once logged out', () => {
    renderApp({ user: null, loginRefused: true });
    expect(screen.queryByText(REFUSED)).toBeNull();
  });
});

describe('Log in with email (a sign-in link)', () => {
  const SENT =
    'Check your email for the sign-in link. We sent it to sam@example.com. Open it in this browser, and this tab logs in by itself.';
  const emailField = () =>
    within(chooser()).getByRole('textbox', { name: 'Email address' });
  const buttonTexts = () =>
    within(chooser())
      .getAllByRole('button')
      .map((b) => b.textContent);

  test('the providers, then “or sign in with”, then the email field and Sign in: the pop-up opens even with one provider', async () => {
    const { engine, user } = renderApp({
      loginProviders: ['google'],
      loginEmail: true,
    });
    await user.click(headerLogIn());
    expect(engine.login).not.toHaveBeenCalled();
    expect(buttonTexts()).toEqual(['Sign in with Google', 'Sign in', 'Cancel']);
    expect(chooser()).toHaveTextContent('or sign in with');
    expect(emailField()).toHaveAttribute('type', 'email');
    expect(emailField()).toHaveAttribute('placeholder', 'Email address');
    expect(emailField()).toHaveAttribute('autocomplete', 'email');
  });

  test('email only: the field under the heading, with no line and no provider', async () => {
    const { user } = renderApp({ loginProviders: [], loginEmail: true });
    await user.click(headerLogIn());
    expect(buttonTexts()).toEqual(['Sign in', 'Cancel']);
    expect(chooser()).not.toHaveTextContent('or sign in with');
  });

  test('not an email address: says so, and sends nothing', async () => {
    const { engine, user } = renderApp({ loginEmail: true });
    await user.click(headerLogIn());
    await user.click(
      within(chooser()).getByRole('button', { name: 'Sign in' }),
    );
    expect(within(chooser()).getByRole('alert')).toHaveTextContent(
      'Enter a valid email address.',
    );
    await user.type(emailField(), 'sam@');
    await user.click(
      within(chooser()).getByRole('button', { name: 'Sign in' }),
    );
    expect(within(chooser()).getByRole('alert')).toHaveTextContent(
      'Enter a valid email address.',
    );
    expect(engine.sendLoginLink).not.toHaveBeenCalled();
  });

  test('sends the link to the trimmed email, says where it went, and can send it again', async () => {
    const { engine, user } = renderApp({ loginEmail: true });
    await user.click(headerLogIn());
    await user.type(emailField(), '  sam@example.com ');
    await user.click(
      within(chooser()).getByRole('button', { name: 'Sign in' }),
    );
    expect(engine.sendLoginLink).toHaveBeenCalledWith('sam@example.com');
    expect(await within(chooser()).findByRole('status')).toHaveTextContent(
      SENT,
    );
    expect(within(chooser()).queryByRole('alert')).toBeNull();
    await user.click(
      within(chooser()).getByRole('button', { name: 'Send the link again' }),
    );
    expect(engine.sendLoginLink).toHaveBeenCalledTimes(2);
  });

  test('Enter in the field sends it too', async () => {
    const { engine, user } = renderApp({ loginEmail: true });
    await user.click(headerLogIn());
    await user.type(emailField(), 'sam@example.com{Enter}');
    expect(engine.sendLoginLink).toHaveBeenCalledWith('sam@example.com');
  });

  test('while it sends, Sign in waits: a second press sends nothing', async () => {
    const { engine, user } = renderApp({ loginEmail: true });
    engine.sendLoginLink.mockImplementationOnce(() => new Promise(() => {}));
    await user.click(headerLogIn());
    await user.type(emailField(), 'sam@example.com');
    await user.click(
      within(chooser()).getByRole('button', { name: 'Sign in' }),
    );
    expect(
      within(chooser()).getByRole('button', { name: 'Sign in' }),
    ).toBeDisabled();
    expect(engine.sendLoginLink).toHaveBeenCalledTimes(1);
  });

  test('a link that didn’t go: why, under the field', async () => {
    const { engine, user } = renderApp({ loginEmail: true });
    await user.click(headerLogIn());
    await user.type(emailField(), 'sam@example.com');
    for (const [err, text] of [
      [new LoginError('invalid-email'), 'Enter a valid email address.'],
      [
        new LoginError('too-many-requests'),
        'Too many sign-in emails. Try again later.',
      ],
      [new LoginError('failed'), "Couldn't send the link. Try again."],
      [new Error('offline'), "Couldn't send the link. Try again."],
    ] as const) {
      engine.sendLoginLink.mockRejectedValueOnce(err);
      await user.click(
        within(chooser()).getByRole('button', { name: 'Sign in' }),
      );
      expect(await within(chooser()).findByRole('alert')).toHaveTextContent(
        text,
      );
      expect(within(chooser()).queryByRole('status')).toBeNull();
    }
  });

  test('the login from the link page closes the pop-up', async () => {
    const { engine, user } = renderApp({ loginEmail: true });
    await user.click(headerLogIn());
    await user.type(emailField(), 'sam@example.com{Enter}');
    await within(chooser()).findByRole('status');
    act(() => engine.set({ user: SAM }));
    await waitFor(() => expect(noChooser()).toBeNull());
  });

  test('cancelled after sending, then the link logs in: nothing comes back', async () => {
    const { engine, user } = renderApp({ loginEmail: true });
    await user.click(headerLogIn());
    await user.type(emailField(), 'sam@example.com{Enter}');
    await within(chooser()).findByRole('status');
    await user.click(within(chooser()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(noChooser()).toBeNull());
    act(() => engine.set({ user: SAM }));
    expect(noChooser()).toBeNull();
  });

  test('opened again: an empty field, nothing said', async () => {
    const { user } = renderApp({ loginEmail: true });
    await user.click(headerLogIn());
    await user.type(emailField(), 'sam@example.com{Enter}');
    await within(chooser()).findByRole('status');
    await user.click(within(chooser()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(noChooser()).toBeNull());
    await user.click(headerLogIn());
    expect(emailField()).toHaveValue('');
    expect(within(chooser()).queryByRole('status')).toBeNull();
  });

  test('a provider window closed with the email field there: the pop-up stays open', async () => {
    const { engine, user } = renderApp({
      loginProviders: ['google'],
      loginEmail: true,
    });
    engine.login.mockRejectedValueOnce(new LoginError('cancelled'));
    await user.click(headerLogIn());
    await user.click(
      within(chooser()).getByRole('button', { name: 'Sign in with Google' }),
    );
    await waitFor(() =>
      expect(
        within(chooser()).getByRole('button', { name: 'Sign in with Google' }),
      ).toBeEnabled(),
    );
    expect(emailField()).toBeInTheDocument();
  });
});
