// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import { currentLanguage, i18n, t } from './i18n';
import { LOADERS } from './i18n/load';
import { startLanguage } from './startLanguage';
import { hrefOf } from './ui/tabLanguage';

/*
 * Which language the page starts in, and what it does to the address
 * (apps/web/CLAUDE.md, "Languages").
 */

const address = () =>
  window.location.pathname + window.location.search + window.location.hash;

/** Opens `path` as a browser that speaks `browser` does. */
function open(path: string, browser: string[] = ['en-US']) {
  window.history.replaceState(null, '', path);
  vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(browser);
  return startLanguage(window);
}

afterEach(async () => {
  await open('/');
  vi.restoreAllMocks();
});

test('a Vietnamese browser gets Vietnamese, at its address', async () => {
  const entries = window.history.length;
  await open('/?a=1#7Q4-KX9', ['vi-VN', 'en']);
  expect(t('action.logIn')).toBe('Đăng nhập');
  expect(address()).toBe('/vi?a=1#7Q4-KX9');
  expect(document.documentElement.lang).toBe('vi');
  expect(hrefOf('contact')).toBe('/vi/contact');
  expect(window.history.length).toBe(entries);
});

test('an English one stays where it is', async () => {
  await open('/contact?a=1');
  expect(currentLanguage()).toBe('en');
  expect(address()).toBe('/contact?a=1');
  expect(document.documentElement.lang).toBe('en');
});

test('a language in the address stays, whatever the browser says', async () => {
  await open('/vi/contact');
  expect(currentLanguage()).toBe('vi');
  expect(address()).toBe('/vi/contact');
});

test('?lang=en asks for English, and stays: a reload shows it again', async () => {
  await open('/contact?a=1&lang=en#x', ['vi']);
  expect(currentLanguage()).toBe('en');
  expect(address()).toBe('/contact?a=1&lang=en#x');
  expect(hrefOf('home')).toBe('/?lang=en');
});

test('it means nothing where the address has a language', async () => {
  await open('/vi?a=1&lang=en');
  expect(currentLanguage()).toBe('vi');
  expect(address()).toBe('/vi?a=1');
});

test('without its texts, the page is in English, at the English address', async () => {
  const load = vi.spyOn(LOADERS, 'vi').mockRejectedValue(new Error('offline'));
  i18n.removeResourceBundle('vi', 'translation');
  for (const path of ['/contact', '/vi/contact']) {
    document.documentElement.lang = 'vi';
    await open(path, ['vi']);
    expect(currentLanguage()).toBe('en');
    expect(address()).toBe('/contact');
    expect(document.documentElement.lang).toBe('en');
  }
  expect(load).toHaveBeenCalledTimes(2);
});

test('the email link’s page has one address, in any language', async () => {
  await open('/login/email?mode=signIn', ['vi']);
  expect(currentLanguage()).toBe('vi');
  expect(address()).toBe('/login/email?mode=signIn');
});
