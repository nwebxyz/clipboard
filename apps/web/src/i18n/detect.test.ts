import { expect, test } from 'vitest';
import { detectLanguage } from './detect';

/** What a visitor with an English browser and no cookie gets at `/`, but for `from`. */
const detect = (from: Partial<Parameters<typeof detectLanguage>[0]> = {}) =>
  detectLanguage({
    pathname: '/',
    search: '',
    cookie: '',
    browser: ['en-US', 'en'],
    ...from,
  });

test('the address’s language comes first', () => {
  const from = { pathname: '/vi/contact', cookie: 'lang=en' };
  expect(detect(from)).toEqual({ language: 'vi', picked: false });
  expect(detect({ ...from, search: '?lang=en' }).language).toBe('vi');
});

test('then the picked one, in the cookie', () => {
  expect(detect({ cookie: 'lang=vi' })).toEqual({
    language: 'vi',
    picked: false,
  });
  expect(detect({ cookie: 'lang=en', browser: ['vi'] }).language).toBe('en');
});

test('then the browser’s, in the person’s order', () => {
  expect(detect({ browser: ['vi-VN', 'en'] }).language).toBe('vi');
  expect(detect({ browser: ['en-US', 'vi'] }).language).toBe('en');
  expect(detect({ browser: ['sw', 'VI', 'en'] }).language).toBe('vi');
});

test('and English for anyone else', () => {
  expect(detect({ browser: ['sw', 'xx-YY'] }).language).toBe('en');
  expect(detect({ browser: [] }).language).toBe('en');
});

test.each(['lang=xx', 'lang=__proto__', 'lang=', 'lang', 'language=vi', ';;'])(
  'a cookie that says %s is as good as none',
  (cookie) => {
    expect(detect({ cookie, browser: ['vi'] }).language).toBe('vi');
    expect(detect({ cookie }).language).toBe('en');
  },
);

test('?lang=en is a pick of English, and its only value', () => {
  const vietnamese = { cookie: 'lang=vi', browser: ['vi'] };
  expect(detect({ ...vietnamese, search: '?a=1&lang=en' })).toEqual({
    language: 'en',
    picked: true,
  });
  expect(detect({ search: '?lang=vi' })).toEqual({
    language: 'en',
    picked: false,
  });
});
