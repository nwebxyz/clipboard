// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { readFileSync } from 'node:fs';
import { Tier } from '@clipboard/proto-gen';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { EngineState } from '../client/types.js';
import { App } from './App.js';
import { type AppInfo, EngineProvider } from './EngineContext.js';
import { tokens } from './theme.js';
import { createFakeEngine } from './testing/fakeEngine.js';

afterEach(cleanup);

const GITHUB = 'https://github.com/example/clipboard';
const EMAIL = 'hello@example.test';
const SAM = { id: 'user-sam', name: 'Sam', tier: Tier.FREE };

function renderApp(
  state: Partial<EngineState> = {},
  info: AppInfo = { githubUrl: GITHUB, contactEmail: EMAIL },
) {
  const engine = createFakeEngine(state);
  render(
    <EngineProvider engine={engine} {...info}>
      <App />
    </EngineProvider>,
  );
  return engine;
}

const header = () => screen.getByRole('banner');
const footer = () => screen.getByRole('contentinfo');

describe('hero', () => {
  test('leads with "Online clipboard", in the brand colour', () => {
    renderApp();
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1).toHaveTextContent(
      'Online clipboard: send anything to any device',
    );
    expect(within(h1).getByText('Online clipboard')).toHaveClass('kw');
  });
});

describe('demo label', () => {
  test('the header shows the label it is given', () => {
    renderApp({}, { demoLabel: 'Demo · nothing leaves this tab' });
    expect(
      within(header()).getByText('Demo · nothing leaves this tab'),
    ).toBeInTheDocument();
  });

  test('without one, the header shows no demo label', () => {
    renderApp();
    expect(within(header()).queryByText(/demo/i)).not.toBeInTheDocument();
  });
});

describe('header links', () => {
  test('Home, and Contact as mailto: the contact email', () => {
    renderApp();
    const nav = within(header()).getByRole('navigation');
    expect(within(nav).getByRole('link', { name: 'Home' })).toHaveAttribute(
      'href',
      '/',
    );
    expect(within(nav).getByRole('link', { name: 'Contact' })).toHaveAttribute(
      'href',
      `mailto:${EMAIL}`,
    );
  });

  test('Home and the logo go back to the top: a reload would end the clipboards', async () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    try {
      renderApp();
      const home = within(header()).getByRole('link', { name: 'Home' });
      const logo = within(header()).getByRole('link', {
        name: 'clipboard.now',
      });
      // fireEvent.click is false when the click's default was prevented.
      expect(fireEvent.click(home)).toBe(false);
      expect(fireEvent.click(logo)).toBe(false);
      // A new tab still opens the page.
      expect(fireEvent.click(home, { metaKey: true })).toBe(true);
      await userEvent.click(
        within(header()).getByRole('button', { name: 'Menu' }),
      );
      expect(
        fireEvent.click(screen.getByRole('menuitem', { name: 'Home' })),
      ).toBe(false);
      expect(scrollTo).toHaveBeenCalledTimes(3);
    } finally {
      scrollTo.mockRestore();
    }
  });

  test('without a contact email, Contact is hidden in the header and the footer', () => {
    renderApp({}, { githubUrl: GITHUB });
    expect(screen.queryByRole('link', { name: 'Contact' })).toBeNull();
    expect(within(header()).getByRole('link', { name: 'Home' })).toBeVisible();
  });

  test('the GitHub link opens the configured URL, as a desktop-only nav link', () => {
    renderApp();
    const gh = within(header()).getByRole('link', { name: 'GitHub' });
    expect(gh).toHaveAttribute('href', GITHUB);
    expect(gh).toHaveAttribute('target', '_blank');
    // The mockup's class for it; its narrow layout hides every nav link.
    expect(gh).toHaveClass('gh');
    expect(gh.closest('nav')).not.toBeNull();
  });

  test('without a GitHub URL, there is no GitHub link anywhere', () => {
    renderApp({}, { contactEmail: EMAIL });
    expect(screen.queryByRole('link', { name: 'GitHub' })).toBeNull();
  });

  test('the menu button opens Home and Contact only: no GitHub link on mobile', async () => {
    renderApp();
    const button = within(header()).getByRole('button', { name: 'Menu' });
    expect(button).toHaveClass('burger');
    await userEvent.click(button);
    const menu = screen.getByRole('menu');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((m) => m.textContent),
    ).toEqual(['Home', 'Contact']);
    expect(
      within(menu).getByRole('menuitem', { name: 'Contact' }),
    ).toHaveAttribute('href', `mailto:${EMAIL}`);
  });

  test('without a contact email, the menu has Home only', async () => {
    renderApp({}, { githubUrl: GITHUB });
    await userEvent.click(
      within(header()).getByRole('button', { name: 'Menu' }),
    );
    expect(
      within(screen.getByRole('menu'))
        .getAllByRole('menuitem')
        .map((m) => m.textContent),
    ).toEqual(['Home']);
  });
});

describe('footer links', () => {
  test('Contact, GitHub and Security, built from the configuration', () => {
    renderApp();
    const f = within(footer());
    expect(f.getByRole('link', { name: 'Contact' })).toHaveAttribute(
      'href',
      `mailto:${EMAIL}`,
    );
    expect(f.getByRole('link', { name: 'GitHub' })).toHaveAttribute(
      'href',
      GITHUB,
    );
    expect(f.getByRole('link', { name: 'Security' })).toHaveAttribute(
      'href',
      `${GITHUB}/security/policy`,
    );
  });

  test('a GitHub URL with a trailing slash still makes one Security link', () => {
    renderApp({}, { githubUrl: `${GITHUB}/` });
    expect(
      within(footer()).getByRole('link', { name: 'Security' }),
    ).toHaveAttribute('href', `${GITHUB}/security/policy`);
  });

  test('without a GitHub URL, Security is hidden', () => {
    renderApp({}, { contactEmail: EMAIL });
    expect(
      within(footer()).queryByRole('link', { name: 'Security' }),
    ).toBeNull();
    expect(
      within(footer()).getByRole('link', { name: 'Contact' }),
    ).toBeVisible();
  });

  test('with neither, the footer has no links', () => {
    renderApp({}, {});
    expect(within(footer()).queryAllByRole('link')).toEqual([]);
    expect(footer()).toHaveTextContent('© 2026 clipboard.now');
  });
});

describe('log in', () => {
  test('shows when login is available and nobody is logged in, and logs in', async () => {
    const engine = renderApp({ loginAvailable: true, user: null });
    await userEvent.click(
      within(header()).getByRole('button', { name: 'Log in' }),
    );
    expect(engine.login).toHaveBeenCalledOnce();
  });

  test('never shows with login off', () => {
    renderApp({ loginAvailable: false, user: null });
    expect(screen.queryByRole('button', { name: 'Log in' })).toBeNull();
  });

  test('a logged-in user sees their name, not Log in', () => {
    renderApp({ loginAvailable: true, user: SAM });
    expect(screen.queryByRole('button', { name: 'Log in' })).toBeNull();
    expect(within(header()).getByText('Sam')).toBeInTheDocument();
  });

  test('follows the engine: Log in goes once the user logs in', () => {
    const engine = renderApp({ loginAvailable: true, user: null });
    expect(
      within(header()).getByRole('button', { name: 'Log in' }),
    ).toBeInTheDocument();
    act(() => engine.set({ user: SAM }));
    expect(screen.queryByRole('button', { name: 'Log in' })).toBeNull();
    expect(within(header()).getByText('Sam')).toBeInTheDocument();
  });
});

describe('about and questions', () => {
  test('the About and FAQ sections follow the page', () => {
    renderApp();
    expect(
      screen.getByRole('heading', { name: 'What is clipboard.now?' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Common questions' }),
    ).toBeInTheDocument();
  });

  test('the FAQ names no limit or duration: those depend on the server', () => {
    renderApp();
    const faq = screen
      .getByRole('heading', { name: 'Common questions' })
      .closest('section');
    expect(faq).not.toBeNull();
    expect(faq?.textContent).not.toMatch(
      /\d+\s*(devices?|minutes?|hours?|days?|[KMG]B)\b/i,
    );
  });

  test('the FAQ says that your own devices trust the server to join', () => {
    renderApp();
    expect(
      screen.getByText(/your devices join your own clipboards by themselves/),
    ).toBeInTheDocument();
  });
});

describe('theme', () => {
  test("its tokens are home.css's :root variables", () => {
    // Read from disk: the test runner hands CSS imports over empty.
    const homeCss = readFileSync(
      `${import.meta.dirname}/styles/home.css`,
      'utf8',
    );
    const root = /:root\s*{([^}]*)}/.exec(homeCss)?.[1] ?? '';
    const vars = Object.fromEntries(
      [...root.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [
        m[1],
        m[2]?.trim(),
      ]),
    );
    expect(vars).toEqual(tokens);
  });
});
