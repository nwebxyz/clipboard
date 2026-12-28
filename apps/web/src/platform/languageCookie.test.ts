import { expect, test } from 'vitest';
import { languageCookie, readLanguageCookie } from './languageCookie';

test('is kept for a year, for the whole site, and over HTTPS alone there', () => {
  const cookie = 'lang=vi; Path=/; Max-Age=31536000; SameSite=Lax';
  expect(languageCookie('vi', false)).toBe(cookie);
  expect(languageCookie('vi', true)).toBe(`${cookie}; Secure`);
});

test('is read among others', () => {
  expect(readLanguageCookie('a=1; lang=vi; b=2')).toBe('vi');
  expect(readLanguageCookie('xlang=vi')).toBeUndefined();
  // Another site on the parent domain may have a `lang` of its own.
  expect(readLanguageCookie('lang=xx; lang=vi')).toBe('vi');
});
