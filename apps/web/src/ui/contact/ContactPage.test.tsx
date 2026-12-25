// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { Item_Kind } from '@clipboard/proto-gen';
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
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { EngineState } from '../../client/types';
import { App } from '../App';
import { type AppInfo, EngineProvider } from '../EngineContext';
import { createFakeEngine } from '../testing/fakeEngine';
import {
  itemState,
  MEMBER_CLIPBOARD_ID,
  memberClipboard,
} from '../testing/fixtures';
import { cardOf } from '../testing/renderCards';
import { transferOf } from '../testing/renderStart';

/*
 * The Contact page at /contact, and going between it and the home page: in
 * this tab, with no page load, since that would end the tab's clipboards.
 */

const GITHUB = 'https://github.com/example/clipboard';
const EMAIL = 'hello@example.test';
const INFO: AppInfo = { githubUrl: GITHUB, contactEmail: EMAIL };

function renderAt(
  path: string,
  info: AppInfo = INFO,
  state: Partial<EngineState> = {},
) {
  window.history.replaceState(null, '', path);
  const engine = createFakeEngine(state);
  render(
    <EngineProvider engine={engine} {...info}>
      <App />
    </EngineProvider>,
  );
  return engine;
}

const header = () => within(screen.getByRole('banner'));
const footer = () => within(screen.getByRole('contentinfo'));
const main = () => within(screen.getByRole('main'));
const headerLink = (name: string) => header().getByRole('link', { name });
const title = () => screen.getByRole('heading', { level: 1 }).textContent;

const HOME = 'Online clipboard: send anything to any device';
const CONTACT = 'Get in touch';

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('the page', () => {
  test.each(['/contact', '/contact/'])('%s opens it', (path) => {
    renderAt(path);
    expect(title()).toBe(CONTACT);
  });

  test('its email link is mailto: the contact email', () => {
    renderAt('/contact');
    expect(
      main().getByRole('heading', { name: 'Send us an email' }),
    ).toBeVisible();
    expect(main().getByRole('link', { name: EMAIL })).toHaveAttribute(
      'href',
      `mailto:${EMAIL}`,
    );
  });

  test('its GitHub link opens the configured URL in a new tab', () => {
    renderAt('/contact');
    expect(
      main().getByRole('heading', { name: 'Find us on GitHub' }),
    ).toBeVisible();
    const link = main().getByRole('link', {
      name: 'github.com/example/clipboard',
    });
    expect(link).toHaveAttribute('href', GITHUB);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  test('without a GitHub URL, email is the only way listed', () => {
    renderAt('/contact', { contactEmail: EMAIL });
    expect(
      main()
        .getAllByRole('link')
        .map((a) => a.textContent),
    ).toEqual([EMAIL]);
    expect(main().queryByText(/github/i)).toBeNull();
  });

  test('without a contact email there is no such page: /contact is the home page', () => {
    renderAt('/contact', { githubUrl: GITHUB });
    expect(title()).toBe(HOME);
    expect(headerLink('Home')).toHaveAttribute('aria-current', 'page');
  });

  // /contact has an HTML file of its own (site/plugin.ts), so what the page
  // loaded with says nothing about the home page.
  test.each(['/', '/contact'])(
    'opened at %s, each page has its own title, description and address',
    async (path) => {
      document.title = 'As loaded';
      document.head.insertAdjacentHTML(
        'beforeend',
        '<meta name="description" content="As loaded"><link rel="canonical" href="https://clip.example.test/loaded">',
      );
      const shown = () => ({
        title: document.title,
        description: document.querySelector<HTMLMetaElement>(
          'meta[name="description"]',
        )?.content,
        address: document.querySelector<HTMLLinkElement>(
          'link[rel="canonical"]',
        )?.href,
      });
      const contact = {
        title: 'Contact · clipboard.now',
        description: 'Get in touch with the clipboard.now team.',
        address: 'https://clip.example.test/contact',
      };
      const home = {
        title: 'Online clipboard: send anything to any device · clipboard.now',
        description: expect.stringMatching(/^Online clipboard: /),
        address: 'https://clip.example.test/',
      };
      try {
        renderAt(path);
        expect(shown()).toEqual(path === '/' ? home : contact);
        await userEvent.click(headerLink('Contact'));
        expect(shown()).toEqual(contact);
        await userEvent.click(headerLink('Home'));
        expect(shown()).toEqual(home);
      } finally {
        document.head.replaceChildren();
      }
    },
  );
});

describe('going there and back', () => {
  test.each([
    ['header', () => headerLink('Contact')],
    ['footer', () => footer().getByRole('link', { name: 'Contact' })],
  ])('the %s link opens it with no page load', (_, link) => {
    renderAt('/');
    expect(title()).toBe(HOME);
    // fireEvent.click is false when the click's default was prevented.
    expect(fireEvent.click(link())).toBe(false);
    expect(window.location.pathname).toBe('/contact');
    expect(title()).toBe(CONTACT);
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0 });
  });

  test('so does the mobile menu, which closes', async () => {
    renderAt('/');
    await userEvent.click(header().getByRole('button', { name: 'Menu' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Contact' }));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(window.location.pathname).toBe('/contact');
    expect(title()).toBe(CONTACT);
  });

  test('a click that opens a new tab is left to the browser', () => {
    renderAt('/');
    expect(fireEvent.click(headerLink('Contact'), { metaKey: true })).toBe(
      true,
    );
    expect(window.location.pathname).toBe('/');
    expect(title()).toBe(HOME);
  });

  test('the header marks the page that is open', () => {
    renderAt('/');
    expect(headerLink('Home')).toHaveAttribute('aria-current', 'page');
    expect(headerLink('Contact')).not.toHaveAttribute('aria-current');
    fireEvent.click(headerLink('Contact'));
    expect(headerLink('Contact')).toHaveAttribute('aria-current', 'page');
    expect(headerLink('Contact')).toHaveClass('active');
    expect(headerLink('Home')).not.toHaveAttribute('aria-current');
    expect(headerLink('Home')).not.toHaveClass('active');
  });

  test.each(['Home', 'clipboard.now'])(
    '%s goes back to the home page with no page load',
    (name) => {
      renderAt('/contact');
      expect(fireEvent.click(headerLink(name))).toBe(false);
      expect(window.location.pathname).toBe('/');
      expect(title()).toBe(HOME);
    },
  );

  test("the browser's Back and Forward go between them", async () => {
    renderAt('/');
    fireEvent.click(headerLink('Contact'));
    act(() => window.history.back());
    await waitFor(() => expect(title()).toBe(HOME));
    act(() => window.history.forward());
    await waitFor(() => expect(title()).toBe(CONTACT));
  });

  test('a click on the link of the open page adds nothing to the history', () => {
    renderAt('/contact');
    const before = window.history.length;
    fireEvent.click(headerLink('Contact'));
    expect(window.history.length).toBe(before);
  });
});

describe('the home page meanwhile', () => {
  test('is as it was on the way back: a card folded stays folded', () => {
    renderAt('/', INFO, { clipboards: [memberClipboard()] });
    const card = cardOf(MEMBER_CLIPBOARD_ID) as HTMLDetailsElement;
    expect(card.open).toBe(true);
    card.open = false;
    fireEvent.click(headerLink('Contact'));
    expect(card).not.toBeVisible();
    fireEvent.click(headerLink('Home'));
    expect(cardOf(MEMBER_CLIPBOARD_ID)).toBe(card);
    expect(card.open).toBe(false);
  });

  test('hides a revealed secret', async () => {
    const engine = renderAt('/', INFO, {
      clipboards: [
        memberClipboard({
          items: [
            itemState({
              item: { id: 'item-secret', kind: Item_Kind.SECRET },
              header: {},
            }),
          ],
        }),
      ],
    });
    engine.revealSecret.mockResolvedValue('hunter2');
    await userEvent.click(main().getByRole('button', { name: 'Reveal' }));
    expect(await screen.findByText('hunter2')).toBeVisible();
    fireEvent.click(headerLink('Contact'));
    fireEvent.click(headerLink('Home'));
    expect(screen.queryByText('hunter2')).toBeNull();
    expect(main().getByRole('button', { name: 'Reveal' })).toBeEnabled();
  });

  test('takes no paste until it is open again', async () => {
    const engine = renderAt('/contact');
    // fireEvent.paste is false when the page took the paste.
    const paste = (text: string) =>
      fireEvent.paste(document.body, { clipboardData: transferOf([], text) });
    expect(paste('on Contact')).toBe(true);
    fireEvent.click(headerLink('Home'));
    expect(paste('on Home')).toBe(false);
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalled());
    expect(engine.startClipboard.mock.calls).toEqual([
      [[{ kind: 'text', text: 'on Home' }]],
    ]);
  });

  test('a file dropped on Contact is refused: the browser would open it in place of the page', () => {
    const engine = renderAt('/contact');
    const dataTransfer = {
      ...transferOf([new File(['x'], 'report.pdf')]),
      dropEffect: 'copy',
    };
    expect(fireEvent.dragOver(document.body, { dataTransfer })).toBe(false);
    expect(dataTransfer.dropEffect).toBe('none');
    expect(fireEvent.drop(document.body, { dataTransfer })).toBe(false);
    expect(engine.startClipboard).not.toHaveBeenCalled();
    // Dragged text is the browser's, as anywhere on the web.
    const text = { dataTransfer: transferOf([], 'some text') };
    expect(fireEvent.dragOver(document.body, text)).toBe(true);
  });
});
