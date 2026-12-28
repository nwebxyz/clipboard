// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { type EmailLinkFinish, LoginError } from '../../client/login';
import { i18n, loadLanguage } from '../../i18n';
import { EmailLinkPage } from './EmailLinkPage';

/*
 * The page an email's sign-in link opens (/login/email): it finishes the
 * login in its own tab, starting no clipboard, and says to go back to the tab
 * that asked, or to start a new clipboard here.
 */

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('en');
  window.history.replaceState(null, '', '/');
});

const LINK = '/login/email?apiKey=key&oobCode=code-1&mode=signIn&lang=en';

function finish(
  state: EmailLinkFinish['state'],
  confirm: EmailLinkFinish['confirm'] = vi.fn<EmailLinkFinish['confirm']>(
    async () => 'done',
  ),
): EmailLinkFinish {
  return { state, confirm };
}

function renderPage(finishing: Promise<EmailLinkFinish>) {
  const user = userEvent.setup();
  render(<EmailLinkPage finishing={finishing} />);
  return { user };
}

const heading = (name: string) => screen.findByRole('heading', { name });

describe('the link page', () => {
  // Its one HTML file has the English title.
  test('the tab’s title is in the page’s language', async () => {
    document.title = 'Log in · clipboard.now';
    await loadLanguage('vi');
    await i18n.changeLanguage('vi');
    renderPage(new Promise(() => {}));
    expect(document.title).toBe('Đăng nhập · clipboard.now');
    await act(() => i18n.changeLanguage('en'));
    expect(document.title).toBe('Log in · clipboard.now');
  });

  test('while it logs in: says so', () => {
    renderPage(new Promise(() => {}));
    expect(screen.getByRole('status')).toHaveTextContent('Logging you in…');
  });

  test('logged in: back to the other tab, or start a new clipboard here', async () => {
    renderPage(Promise.resolve(finish('done')));
    expect(await heading("You're logged in")).toBeInTheDocument();
    expect(
      screen.getByText(
        'Your other clipboard.now tab is logged in too. Go back to it to carry on with your clipboards.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Start a new clipboard' }),
    ).toHaveAttribute('href', '/');
    expect(
      screen.getByText('Opens clipboard.now in this tab.'),
    ).toBeInTheDocument();
  });

  test('a link that can’t log in: expired, with Start a new clipboard', async () => {
    renderPage(Promise.resolve(finish('expired')));
    expect(await heading('This link has expired')).toBeInTheDocument();
    expect(
      screen.getByText(
        'A sign-in link works once, and only for a while. Choose Log in on clipboard.now to get a new one.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Start a new clipboard' }),
    ).toHaveAttribute('href', '/');
  });

  test('opened in another browser: asks for the email, then logs in with it trimmed', async () => {
    const confirm = vi.fn<EmailLinkFinish['confirm']>(async () => 'done');
    const { user } = renderPage(
      Promise.resolve(finish('needs-email', confirm)),
    );
    expect(await heading('Finish logging in')).toBeInTheDocument();
    expect(
      screen.getByText(
        'This link was opened in a different browser from the one that asked for it. Enter your email to log in here.',
      ),
    ).toBeInTheDocument();
    await user.type(
      screen.getByRole('textbox', { name: 'Email address' }),
      '  sam@example.com ',
    );
    await user.click(screen.getByRole('button', { name: 'Log in' }));
    expect(confirm).toHaveBeenCalledWith('sam@example.com');
    expect(await heading("You're logged in")).toBeInTheDocument();
    // Only this browser: the one that asked shares no login with it.
    expect(
      screen.getByText(
        'This browser is logged in. To log in on the other device too, choose Log in there and open the new link on that device.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Your other clipboard.now tab/)).toBeNull();
    expect(
      screen.getByRole('link', { name: 'Start a new clipboard' }),
    ).toHaveAttribute('href', '/');
  });

  test('asked for the email, given none that is one: says so, and tries nothing', async () => {
    const confirm = vi.fn<EmailLinkFinish['confirm']>(async () => 'done');
    const { user } = renderPage(
      Promise.resolve(finish('needs-email', confirm)),
    );
    await user.click(await screen.findByRole('button', { name: 'Log in' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Enter a valid email address.',
    );
    expect(confirm).not.toHaveBeenCalled();
  });

  test('given an email that isn’t the link’s: says which one to give', async () => {
    const confirm = vi
      .fn<EmailLinkFinish['confirm']>()
      .mockRejectedValueOnce(new LoginError('invalid-email'));
    const { user } = renderPage(
      Promise.resolve(finish('needs-email', confirm)),
    );
    await user.type(
      await screen.findByRole('textbox', { name: 'Email address' }),
      'kim@example.com',
    );
    await user.click(screen.getByRole('button', { name: 'Log in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Enter the email this link was sent to.',
    );
    expect(screen.getByRole('button', { name: 'Log in' })).toBeEnabled();
  });

  test('any other failure while confirming: try again', async () => {
    const confirm = vi
      .fn<EmailLinkFinish['confirm']>()
      .mockRejectedValueOnce(new LoginError('failed'));
    const { user } = renderPage(
      Promise.resolve(finish('needs-email', confirm)),
    );
    await user.type(
      await screen.findByRole('textbox', { name: 'Email address' }),
      'sam@example.com{Enter}',
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't log in. Try again.",
    );
  });

  test('the link expired while it asked: the expired card', async () => {
    const confirm = vi.fn<EmailLinkFinish['confirm']>(async () => 'expired');
    const { user } = renderPage(
      Promise.resolve(finish('needs-email', confirm)),
    );
    await user.type(
      await screen.findByRole('textbox', { name: 'Email address' }),
      'sam@example.com{Enter}',
    );
    expect(await heading('This link has expired')).toBeInTheDocument();
  });

  test('once used, the link leaves the address: a reload doesn’t try it again', async () => {
    window.history.replaceState(null, '', LINK);
    renderPage(Promise.resolve(finish('done')));
    await heading("You're logged in");
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(window.location.pathname).toBe('/login/email');
  });

  test('while it asks for the email, the link stays: a reload can still use it', async () => {
    window.history.replaceState(null, '', LINK);
    renderPage(Promise.resolve(finish('needs-email')));
    await heading('Finish logging in');
    expect(window.location.search).not.toBe('');
  });

  test('Firebase couldn’t start: the page says so', async () => {
    renderPage(Promise.reject(new Error('offline')));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't start in this browser. Reload the page to try again.",
    );
  });
});
