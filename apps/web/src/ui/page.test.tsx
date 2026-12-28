// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { currentLanguage, loadLanguage } from '../i18n';
import { App } from './App';
import { EngineProvider } from './EngineContext';
import { PAGES } from './pageMeta';
import { setTabLanguage } from './tabLanguage';
import { createFakeEngine } from './testing/fakeEngine';
import { ownerClipboard } from './testing/fixtures';

/*
 * Going between pages in a tab that's in another language: the tab stays in
 * it, and its addresses name it.
 */

const SITE = 'https://clip.example.test';

/** The app at `path`, in a tab that's in Vietnamese. */
function renderApp(path = '/vi') {
  window.history.replaceState(null, '', path);
  setTabLanguage('vi');
  render(
    <EngineProvider
      engine={createFakeEngine({ clipboards: [ownerClipboard()] })}
      contactEmail="hello@example.test"
    >
      <App />
    </EngineProvider>,
  );
}

const header = () => within(screen.getByRole('banner'));
const heading = () => screen.getByRole('heading', { level: 1 }).textContent;
const HOME = 'Clipboard online: gửi mọi thứ tới mọi thiết bị';

/** The browser's Back, done when the page has heard of it. */
async function goBack() {
  await act(async () => {
    const heard = new Promise((resolve) =>
      window.addEventListener('popstate', resolve, { once: true }),
    );
    window.history.back();
    await heard;
  });
}

const everyLanguage = PAGES.contact.languages;

beforeEach(async () => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  await loadLanguage('vi');
});
afterEach(() => {
  cleanup();
  PAGES.contact.languages = everyLanguage;
  window.history.replaceState(null, '', '/');
  setTabLanguage('en');
  document.head.innerHTML = '';
  vi.restoreAllMocks();
});

test('links lead to pages in the tab’s language', async () => {
  renderApp();
  expect(heading()).toBe(HOME);
  const contact = header().getByRole('link', { name: 'Liên hệ' });
  expect(contact).toHaveAttribute('href', '/vi/contact');
  for (const home of header().getAllByRole('link', { name: /Trang chủ|now/ })) {
    expect(home).toHaveAttribute('href', '/vi');
  }

  await userEvent.click(contact);
  expect(window.location.pathname).toBe('/vi/contact');
  expect(heading()).toBe('Liên hệ với chúng tôi');
});

test('Back shows the page before, in the language the tab has now', async () => {
  renderApp('/vi');
  await userEvent.click(header().getByRole('link', { name: 'Liên hệ' }));
  await act(async () => setTabLanguage('en'));
  expect(window.location.pathname).toBe('/contact');
  expect(heading()).toBe('Get in touch');

  await goBack();
  expect(heading()).toBe('Online clipboard: send anything to any device');
  expect(window.location.pathname).toBe('/');
});

describe('a page the tab’s language lacks', () => {
  beforeEach(() => {
    PAGES.contact.languages = ['en'];
  });

  test('is shown in English, and the next link leads back', async () => {
    renderApp();
    const contact = header().getByRole('link', { name: 'Liên hệ' });
    expect(contact).toHaveAttribute('href', '/contact');
    await userEvent.click(contact);
    expect(window.location.pathname).toBe('/contact');
    expect(heading()).toBe('Get in touch');

    const home = header().getByRole('link', { name: 'Home' });
    expect(home).toHaveAttribute('href', '/vi');
    await userEvent.click(home);
    expect(window.location.pathname).toBe('/vi');
    expect(heading()).toBe(HOME);
  });

  test('the same on arriving at it', () => {
    renderApp('/vi/contact');
    expect(window.location.pathname).toBe('/contact');
    expect(currentLanguage()).toBe('en');
    expect(header().getByRole('link', { name: 'Home' })).toHaveAttribute(
      'href',
      '/vi',
    );
  });
});

test('a share link names no language: whoever opens it gets their own', () => {
  renderApp();
  expect(screen.getByText(/#7Q4-?KX9/).textContent).not.toContain('/vi');
});

describe('the document', () => {
  const alternates = () =>
    [...document.head.querySelectorAll('link[rel="alternate"]')].map((link) => [
      link.getAttribute('hreflang'),
      link.getAttribute('href'),
    ]);

  test('names the page’s address, and the same page in each language', async () => {
    document.head.innerHTML = `<link rel="canonical" href="${SITE}/vi" />
      <link rel="alternate" hreflang="old" href="${SITE}/old" />`;
    const canonical = document.head.querySelector('link');
    renderApp();
    expect(canonical).toHaveAttribute('href', `${SITE}/vi`);
    expect(alternates()).toEqual([
      ['en', `${SITE}/`],
      ['vi', `${SITE}/vi`],
      ['zh', `${SITE}/zh`],
      ['es', `${SITE}/es`],
      ['pt', `${SITE}/pt`],
      ['id', `${SITE}/id`],
      ['fr', `${SITE}/fr`],
      ['ja', `${SITE}/ja`],
      ['de', `${SITE}/de`],
      ['it', `${SITE}/it`],
      ['x-default', `${SITE}/`],
    ]);

    await userEvent.click(header().getByRole('link', { name: 'Liên hệ' }));
    expect(canonical).toHaveAttribute('href', `${SITE}/vi/contact`);
    expect(alternates().slice(0, 3)).toEqual([
      ['en', `${SITE}/contact`],
      ['vi', `${SITE}/vi/contact`],
      ['zh', `${SITE}/zh/contact`],
    ]);
    expect(alternates().at(-1)).toEqual(['x-default', `${SITE}/contact`]);
  });

  test('names the plain address where it asks for English', () => {
    document.head.innerHTML = `<link rel="canonical" href="${SITE}/" />`;
    renderApp('/contact');
    act(() => setTabLanguage('en', true));
    expect(window.location.search).toBe('?lang=en');
    expect(document.head.querySelector('link')).toHaveAttribute(
      'href',
      `${SITE}/contact`,
    );
  });

  test('names none in a build with no address of its own', () => {
    renderApp();
    expect(alternates()).toEqual([]);
  });
});
