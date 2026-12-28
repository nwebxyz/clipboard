// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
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
import { currentLanguage, i18n } from '../../i18n';
import { LOADERS } from '../../i18n/load';
import { App } from '../App';
import { EngineProvider } from '../EngineContext';
import { PAGES } from '../pageMeta';
import { setTabLanguage } from '../tabLanguage';
import { createFakeEngine } from '../testing/fakeEngine';
import { deferred } from '../testing/renderStart';

/*
 * The language menu: its links, and a pick, which changes the page with no
 * page load (a load would end the tab's clipboards).
 */

function renderApp(path = '/') {
  window.history.replaceState(null, '', path);
  render(
    <EngineProvider
      engine={createFakeEngine()}
      contactEmail="hello@example.test"
    >
      <App />
    </EngineProvider>,
  );
  return userEvent.setup();
}

const header = () => within(screen.getByRole('banner'));
const openMenu = () => header().getByRole('button', { name: /^Language|Ngôn/ });
const entry = (name: string) => screen.getByRole('menuitemradio', { name });
const heading = () =>
  screen.getByRole('heading', { level: 1, hidden: true }).textContent;
const address = () =>
  window.location.pathname + window.location.search + window.location.hash;

const VIETNAMESE = 'Clipboard online: gửi mọi thứ tới mọi thiết bị';
const ENGLISH = 'Online clipboard: send anything to any device';

const everyLanguage = PAGES.contact.languages;

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  PAGES.contact.languages = everyLanguage;
  window.history.replaceState(null, '', '/');
  setTabLanguage('en');
  i18n.removeResourceBundle('vi', 'translation');
  i18n.removeResourceBundle('fr', 'translation');
});

describe('the list', () => {
  test('names each language in itself, a link to this page in it', async () => {
    const user = renderApp('/contact');
    await user.click(openMenu());
    const entries = screen.getAllByRole('menuitemradio');
    expect(
      entries.map((e) => [
        e.textContent,
        e.getAttribute('href'),
        e.getAttribute('aria-checked'),
      ]),
    ).toEqual([
      // A new tab at /contact would find the browser's language again.
      ['English', '/contact?lang=en', 'true'],
      ['Tiếng Việt', '/vi/contact', 'false'],
      ['中文', '/zh/contact', 'false'],
      ['Español', '/es/contact', 'false'],
      ['Português', '/pt/contact', 'false'],
      ['Bahasa Indonesia', '/id/contact', 'false'],
      ['Français', '/fr/contact', 'false'],
      ['日本語', '/ja/contact', 'false'],
      ['Deutsch', '/de/contact', 'false'],
      ['Italiano', '/it/contact', 'false'],
    ]);
    // A screen reader says each name in its own voice.
    expect(screen.getByText('Tiếng Việt')).toHaveAttribute('lang', 'vi');
    expect(screen.getByText('中文')).toHaveAttribute('lang', 'zh-Hans');
  });

  test('leads to the home page in a language this page lacks', async () => {
    PAGES.contact.languages = ['en'];
    const user = renderApp('/contact');
    await user.click(openMenu());
    expect(entry('Tiếng Việt')).toHaveAttribute('href', '/vi');
    await user.click(entry('Tiếng Việt'));
    await waitFor(() => expect(address()).toBe('/vi'));
    expect(heading()).toBe(VIETNAMESE);
  });

  test('is in the phone’s menu too, under the language’s name', async () => {
    const user = renderApp();
    await user.click(header().getByRole('button', { name: 'Menu' }));
    await user.click(screen.getByRole('menuitem', { name: /English/ }));
    await user.click(entry('Tiếng Việt'));
    await waitFor(() => expect(heading()).toBe(VIETNAMESE));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });
});

describe('a pick', () => {
  test('of English, where the browser’s language is another, stays in the address', async () => {
    vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(['vi-VN']);
    const user = renderApp('/?a=1#about');
    await user.click(openMenu());
    await user.click(entry('Tiếng Việt'));
    await waitFor(() => expect(address()).toBe('/vi?a=1#about'));
    await user.click(openMenu());
    await user.click(entry('English'));
    // A reload at the plain address would show Vietnamese again.
    await waitFor(() => expect(address()).toBe('/?a=1&lang=en#about'));
    expect(heading()).toBe(ENGLISH);

    await user.click(header().getByRole('link', { name: 'Contact' }));
    expect(address()).toBe('/contact?lang=en');
    await user.click(openMenu());
    await user.click(entry('Tiếng Việt'));
    await waitFor(() => expect(address()).toBe('/vi/contact'));
  });

  test('is kept nowhere: the next visit gets the browser’s language', async () => {
    const user = renderApp();
    await user.click(openMenu());
    await user.click(entry('Tiếng Việt'));
    await waitFor(() => expect(heading()).toBe(VIETNAMESE));
    expect(document.cookie).toBe('');
    expect(localStorage.length + sessionStorage.length).toBe(0);
  });

  test('changes the page in place, and its address', async () => {
    const user = renderApp('/?a=1#about');
    const entries = window.history.length;
    await user.click(openMenu());
    await user.click(entry('Tiếng Việt'));
    await waitFor(() => expect(heading()).toBe(VIETNAMESE));
    expect(address()).toBe('/vi?a=1#about');
    expect(window.history.length).toBe(entries);
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());

    await user.click(openMenu());
    expect(entry('Tiếng Việt')).toHaveAttribute('aria-checked', 'true');
    await user.click(entry('English'));
    await waitFor(() => expect(heading()).toBe(ENGLISH));
    expect(address()).toBe('/?a=1#about');
  });

  test('with ⌘ or Ctrl held is the browser’s, for a new tab', async () => {
    const user = renderApp();
    await user.click(openMenu());
    for (const held of [{ metaKey: true }, { ctrlKey: true }]) {
      // Not prevented: jsdom then says it can't navigate.
      const event = new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        ...held,
      });
      window.addEventListener('click', (e) => e.preventDefault(), {
        once: true,
      });
      const prevented = vi.spyOn(event, 'preventDefault');
      fireEvent(entry('Tiếng Việt'), event);
      expect(prevented).toHaveBeenCalledTimes(1);
    }
    expect(currentLanguage()).toBe('en');
  });

  test('of two in a row on a slow network, the last one stays', async () => {
    const slow = deferred<{ default: object }>();
    vi.spyOn(LOADERS, 'vi').mockReturnValue(slow.promise);
    const user = renderApp();
    await user.click(openMenu());
    await user.click(entry('Tiếng Việt'));
    await user.click(entry('English'));
    await act(async () => slow.resolve({ default: {} }));
    expect(currentLanguage()).toBe('en');
    expect(address()).toBe('/');
  });

  test('whose texts don’t load says so, changes nothing, and can be tried again', async () => {
    vi.spyOn(LOADERS, 'vi').mockRejectedValueOnce(new Error('offline'));
    const user = renderApp();
    await user.click(openMenu());
    await user.click(entry('Tiếng Việt'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't load Tiếng Việt. Try again, or reload the page.",
    );
    expect(heading()).toBe(ENGLISH);
    expect(address()).toBe('/');

    await user.click(entry('Tiếng Việt'));
    await waitFor(() => expect(heading()).toBe(VIETNAMESE));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
