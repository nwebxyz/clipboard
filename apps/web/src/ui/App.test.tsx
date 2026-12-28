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
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { EngineState } from '../client/types';
import { currentLanguage, i18n } from '../i18n';
import type { Message } from '../i18n/message';
import { App } from './App';
import { type AppInfo, EngineProvider } from './EngineContext';
import { Icon } from './icons';
import { theme, tokens } from './theme';
import { createFakeEngine } from './testing/fakeEngine';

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
const sectionOf = (name: string) => {
  const section = screen.getByRole('heading', { name }).closest('section');
  if (section === null) {
    throw new Error(`no section for ${name}`);
  }
  return section;
};

// Read from disk: the test runner hands CSS imports over empty.
const homeCss = readFileSync(
  `${import.meta.dirname}/styles/home.css`,
  'utf8',
).replace(/\/\*[\s\S]*?\*\//g, '');

/** home.css split into its narrow (mobile) container blocks and the rest. */
function splitNarrow(css: string): { narrow: string; wide: string } {
  const opening = '@container (max-width: 760px) {';
  let narrow = '';
  let wide = '';
  let at = 0;
  for (let start = css.indexOf(opening); start >= 0;) {
    let depth = 0;
    let end = start + opening.length - 1;
    for (; end < css.length; end++) {
      if (css[end] === '{') {
        depth++;
      }
      if (css[end] === '}' && --depth === 0) {
        break;
      }
    }
    wide += css.slice(at, start);
    narrow += css.slice(start + opening.length, end);
    at = end + 1;
    start = css.indexOf(opening, at);
  }
  return { narrow, wide: wide + css.slice(at) };
}

/** The declarations of every rule in `css` whose selectors include `selector`. */
function declarationsOf(css: string, selector: string): string[] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((m) =>
      (m[1] ?? '')
        .split(',')
        .map((s) => s.trim())
        .includes(selector),
    )
    .map((m) => (m[2] ?? '').replace(/\s+/g, ' ').trim());
}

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

/** The demo's label, as src/mock gives it. */
const DEMO_LABEL: Message = {
  say: () =>
    currentLanguage() === 'en'
      ? 'Demo · nothing leaves this tab'
      : 'Démo · rien ne quitte cet onglet',
};

describe('demo label', () => {
  test('the header shows the label it is given', () => {
    renderApp({}, { demoLabel: DEMO_LABEL });
    expect(
      within(header()).getByText('Demo · nothing leaves this tab'),
    ).toBeInTheDocument();
  });

  test('it follows the language', async () => {
    renderApp({}, { demoLabel: DEMO_LABEL });
    await act(() => i18n.changeLanguage('fr'));
    const label = within(header()).getByText(
      'Démo · rien ne quitte cet onglet',
    );
    expect(label).toHaveAttribute('title', 'Démo · rien ne quitte cet onglet');
    await act(() => i18n.changeLanguage('en'));
  });

  test('without one, the header shows no demo label', () => {
    renderApp();
    expect(within(header()).queryByText(/demo/i)).not.toBeInTheDocument();
  });
});

describe('header links', () => {
  test('Home and Contact', () => {
    renderApp();
    const nav = within(header()).getByRole('navigation');
    expect(within(nav).getByRole('link', { name: 'Home' })).toHaveAttribute(
      'href',
      '/',
    );
    expect(within(nav).getByRole('link', { name: 'Contact' })).toHaveAttribute(
      'href',
      '/contact',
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

  test('the menu button opens Home, Contact, GitHub and the language', async () => {
    renderApp();
    const button = within(header()).getByRole('button', { name: 'Menu' });
    expect(button).toHaveClass('burger');
    await userEvent.click(button);
    const menu = screen.getByRole('menu', { name: 'Menu' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((m) => m.textContent),
    ).toEqual(['Home', 'Contact', 'GitHub', 'English']);
    expect(
      within(menu).getByRole('menuitem', { name: 'Contact' }),
    ).toHaveAttribute('href', '/contact');
  });

  test("the menu's GitHub opens the configured URL in a new tab, and the menu closes", async () => {
    renderApp();
    await userEvent.click(
      within(header()).getByRole('button', { name: 'Menu' }),
    );
    const gh = screen.getByRole('menuitem', { name: 'GitHub' });
    expect(gh).toHaveAttribute('href', GITHUB);
    // In this tab, it would end the tab's clipboards.
    expect(gh).toHaveAttribute('target', '_blank');
    expect(gh).toHaveAttribute('rel', 'noopener noreferrer');
    await userEvent.click(gh);
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });

  test('without a contact email or a GitHub URL, the menu has neither', async () => {
    renderApp({}, {});
    await userEvent.click(
      within(header()).getByRole('button', { name: 'Menu' }),
    );
    expect(
      within(screen.getByRole('menu'))
        .getAllByRole('menuitem')
        .map((m) => m.textContent),
    ).toEqual(['Home', 'English']);
  });
});

describe('footer links', () => {
  test('Contact, GitHub and Security, built from the configuration', () => {
    renderApp();
    const f = within(footer());
    expect(f.getByRole('link', { name: 'Contact' })).toHaveAttribute(
      'href',
      '/contact',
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
  test('About and the FAQ are part of the main content', () => {
    renderApp();
    const main = within(screen.getByRole('main'));
    expect(
      main.getByRole('heading', { name: 'What is clipboard.now?' }),
    ).toBeInTheDocument();
    expect(
      main.getByRole('heading', { name: 'Common questions' }),
    ).toBeInTheDocument();
  });

  test('the FAQ names no limit or duration: those depend on the server', () => {
    for (const loginAvailable of [true, false]) {
      renderApp({ loginAvailable });
      expect(sectionOf('Common questions').textContent).not.toMatch(
        /\d+\s*(devices?|minutes?|hours?|days?|[KMG]B)\b/i,
      );
      cleanup();
    }
  });

  const questions = () =>
    [...sectionOf('Common questions').querySelectorAll('summary')].map(
      (x) => x.textContent,
    );

  test('the FAQ opens with security and ends with open source', () => {
    renderApp({ loginAvailable: true });
    expect(questions()).toEqual([
      'Can clipboard.now read what I send?',
      'What if someone else gets my code or link?',
      'How long are my files kept?',
      'Is it free?',
      'Is it anonymous?',
      'Do I need to install anything or log in?',
      'What can I send?',
      'Who can see my device under "On this network"?',
      'Is it open source?',
    ]);
  });

  test('every answer is short: about two lines on desktop', () => {
    for (const loginAvailable of [true, false]) {
      renderApp({ loginAvailable });
      const answers = sectionOf('Common questions').querySelectorAll('p');
      expect(answers).toHaveLength(9);
      for (const answer of answers) {
        expect(answer.textContent.length).toBeLessThanOrEqual(210);
      }
      cleanup();
    }
  });

  test('the first answer links to the security model, which has its limits', () => {
    for (const githubUrl of [GITHUB, `${GITHUB}/`]) {
      renderApp({}, { githubUrl });
      expect(
        within(sectionOf('Common questions')).getByRole('link', {
          name: 'How it works, and its limits',
        }),
      ).toHaveAttribute('href', `${GITHUB}/blob/HEAD/docs/security.md`);
      cleanup();
    }
  });

  test('with no GitHub URL, the FAQ has no link', () => {
    renderApp({}, {});
    expect(
      within(sectionOf('Common questions')).queryByRole('link'),
    ).not.toBeInTheDocument();
  });

  test('with login on, the login and paid plan parts are there', () => {
    renderApp({ loginAvailable: true });
    expect(
      within(sectionOf('What is clipboard.now?')).getByText(
        'Open the page and send. Log in only if you want your own devices listed everywhere.',
      ),
    ).toBeInTheDocument();
    const faq = within(sectionOf('Common questions'));
    expect(
      faq.getByText(/Paid plans .* will come later, alongside the free one\.$/),
    ).toBeInTheDocument();
    expect(
      faq.getByText(/^Yes, unless you choose to log in: /),
    ).toBeInTheDocument();
    expect(
      faq.getByText(/Log in only if you want to reach your own devices/),
    ).toBeInTheDocument();
    expect(
      faq.getByText(/can be higher when you're logged in\.$/),
    ).toBeInTheDocument();
  });

  test('with login off, About says nothing of logging in (its "No account needed" card stays) and the FAQ nothing of logging in, accounts or paid plans', () => {
    renderApp({ loginAvailable: false });
    const about = sectionOf('What is clipboard.now?');
    const faq = sectionOf('Common questions');
    expect(about.textContent).not.toMatch(/log(ged|ging)? ?in/i);
    expect(within(about).getByText('No account needed')).toBeInTheDocument();
    expect(faq.textContent).not.toMatch(
      /log(ged|ging)? ?in|account|my devices|paid/i,
    );
    // The rest stays as written.
    expect(
      within(about).getByText('Open the page and send.'),
    ).toBeInTheDocument();
    expect(questions()).toHaveLength(9);
    expect(questions()).toContain('Do I need to install anything?');
    expect(
      within(faq).getByText('Yes, free to use, with no sign-up.'),
    ).toBeInTheDocument();
    expect(
      within(faq).getByText(/^Yes: no name, no email\. To deliver/),
    ).toBeInTheDocument();
  });
});

describe('theme', () => {
  test("its tokens are home.css's :root variables", () => {
    const root = /:root\s*{([^}]*)}/.exec(homeCss)?.[1] ?? '';
    const vars = Object.fromEntries(
      [...root.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [
        m[1],
        m[2]?.trim(),
      ]),
    );
    expect(vars).toEqual(tokens);
  });

  test('menu items are text buttons: a border on hover, no fill', () => {
    const root = theme.components?.MuiMenuItem?.styleOverrides?.root as Record<
      string,
      unknown
    >;
    // The mockup's .menu items: .btn.btn-text.btn-sm.
    expect(root).toMatchObject({
      color: tokens.deep,
      fontSize: 13,
      fontWeight: 600,
      padding: '6px 12px',
      borderRadius: 8,
    });
    expect(root['&:hover']).toEqual({
      backgroundColor: 'transparent',
      boxShadow: `inset 0 0 0 1.5px ${tokens.btnline}`,
    });
  });

  test("a menu's heading is the mockup's .menu .label", () => {
    const list = theme.components?.MuiMenu?.styleOverrides?.list as Record<
      string,
      unknown
    >;
    const label = /\.menu \.label\s*{([^}]*)}/.exec(homeCss)?.[1] ?? '';
    expect(label).toMatch(/font-size:\s*12px/);
    expect(label).toMatch(/padding:\s*4px 12px/);
    expect(list['& .label']).toEqual({
      fontSize: 12,
      fontWeight: 700,
      color: tokens.muted,
      textTransform: 'uppercase',
      letterSpacing: '0.08em',
      padding: '4px 12px',
    });
  });
});

describe('home.css', () => {
  const { narrow, wide } = splitNarrow(homeCss);

  test('no menu button on desktop: its rule outranks .iconbtn', () => {
    expect(declarationsOf(wide, '.iconbtn').join(' ')).toContain(
      'display: inline-flex;',
    );
    expect(declarationsOf(wide, 'nav .burger')).toContain('display: none;');
    expect(declarationsOf(narrow, 'nav .burger')).toContain(
      'display: inline-flex;',
    );
  });

  test('Log in stays on mobile, where the nav links go into the menu', () => {
    renderApp({ loginAvailable: true, user: null });
    expect(
      within(header()).getByRole('button', { name: 'Log in' }),
    ).toHaveClass('btn', 'login-btn');
    expect(declarationsOf(narrow, 'nav a')).toContain('display: none;');
    for (const selector of ['nav .btn', '.btn', 'nav .login-btn']) {
      expect(declarationsOf(narrow, selector).join(' ')).not.toContain(
        'display: none',
      );
    }
  });

  test("a long name is cut short, so the menu button isn't pushed off the page", () => {
    renderApp({
      loginAvailable: true,
      user: { ...SAM, name: 'Alexandra Johnson-Featherstonehaugh' },
    });
    const name = within(header()).getByText(
      'Alexandra Johnson-Featherstonehaugh',
    );
    expect(name).toHaveClass('user-name');
    expect(declarationsOf(wide, '.user-name').join(' ')).toContain(
      'text-overflow: ellipsis;',
    );
    // What lets it shrink, at every width, and nothing else in its place.
    expect(declarationsOf(wide, 'nav').join(' ')).toContain('min-width: 0;');
    for (const kept of ['.header-brand', 'nav a', '.language-btn']) {
      expect(declarationsOf(wide, kept).join(' '), kept).toContain(
        'flex: none;',
      );
    }
    expect(declarationsOf(wide, '.user-chip').join(' ')).toContain(
      'min-width: 0;',
    );
  });

  test('no GitHub icon in the mobile header (it is in the menu): its rule outranks .gh', () => {
    expect(declarationsOf(wide, '.gh').join(' ')).toContain(
      'display: inline-flex;',
    );
    expect(declarationsOf(narrow, 'nav .gh')).toContain('display: none;');
  });

  test('no demo label on a phone or a tablet: it would clip next to the links or the user chip', () => {
    renderApp({}, { demoLabel: DEMO_LABEL });
    expect(
      within(header()).getByText('Demo · nothing leaves this tab'),
    ).toHaveClass('chip', 'demo-label');
    // The one rule that hides it, and .chip sets no display to outrank.
    expect(
      homeCss.match(/header \.demo-label \{\s*display: none;/g),
    ).toHaveLength(1);
    expect(homeCss).toMatch(
      /@container \(max-width: 960px\) \{[^@]*header \.demo-label \{/,
    );
    expect(declarationsOf(wide, '.chip').join(' ')).not.toContain('display');
  });
});

describe('icons', () => {
  test('without a stroke, an icon has no style, so home.css colours it', () => {
    const { container } = render(<Icon name="lock" size={14} />);
    const svg = container.querySelector('svg');
    expect(svg).toHaveClass('ico');
    expect(svg).not.toHaveAttribute('style');
  });

  test('a stroke colour replaces the current colour, as in the mockup', () => {
    const { container } = render(
      <Icon name="upload" size={28} stroke="var(--brand)" />,
    );
    expect(container.querySelector('svg')).toHaveAttribute(
      'style',
      'stroke: var(--brand);',
    );
  });
});
