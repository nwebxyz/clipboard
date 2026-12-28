// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { detectLanguage } from '../src/i18n/detect';
import { PAGES } from '../src/ui/pageMeta';
import { arrivalScript } from './arrivalScript';

/*
 * The script in the head of a prerendered page with no language in its
 * address: it hides the English page from a visitor who is about to get
 * another language, and from nobody else.
 */

const hidden = () => document.documentElement.classList.contains('arriving');

/** Runs the script as a browser that speaks `browser` does, at `path`. */
function arrive(path: string, browser: string[]) {
  document.documentElement.className = '';
  window.history.replaceState(null, '', path);
  vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(browser);
  window.eval(arrivalScript('home'));
  return hidden();
}

const everyLanguage = PAGES.home.languages;
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  PAGES.home.languages = everyLanguage;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('hides the page from someone about to get another language', () => {
  expect(arrive('/', ['vi-VN', 'en'])).toBe(true);
  expect(arrive('/?a=1', ['VI'])).toBe(true);
});

test('never from an English visitor or a crawler', () => {
  expect(arrive('/', ['en-US', 'vi'])).toBe(false);
  expect(arrive('/', [])).toBe(false);
  expect(arrive('/?lang=en', ['vi'])).toBe(false);
});

test('nor on a page that isn’t in the visitor’s language', () => {
  PAGES.home.languages = ['en'];
  expect(arrive('/', ['vi'])).toBe(false);
});

test('shows it again after 3 seconds, if the app hasn’t drawn', () => {
  arrive('/', ['vi']);
  vi.advanceTimersByTime(2999);
  expect(hidden()).toBe(true);
  vi.advanceTimersByTime(1);
  expect(hidden()).toBe(false);
});

test('agrees with the app on every visitor', () => {
  for (const search of ['', '?lang=en', '?lang=vi', '?a=lang&lang=en']) {
    for (const browser of [
      ['en'],
      ['VI'],
      ['xx', 'vi-VN'],
      ['en', 'vi'],
      ['vienna'],
      [],
    ]) {
      const { language } = detectLanguage({ pathname: '/', search, browser });
      expect(
        arrive(`/${search}`, browser),
        JSON.stringify({ search, browser }),
      ).toBe(language !== 'en');
    }
  }
});
