import { expect, test } from 'vitest';
import { addressOf, splitAddress } from './address';

test.each([
  ['/', null, '/'],
  ['/contact', null, '/contact'],
  ['/contact/', null, '/contact'],
  ['/vi', 'vi', '/'],
  ['/vi/', 'vi', '/'],
  ['/VI', 'vi', '/'],
  ['/vi/contact', 'vi', '/contact'],
  ['/vi/contact/', 'vi', '/contact'],
  // Not a language: only a whole first part is one.
  ['/video', null, '/video'],
  ['/vi-VN', null, '/vi-VN'],
  ['/contact/vi', null, '/contact/vi'],
  // English has no address of its own.
  ['/en', null, '/en'],
])('%s is %s, %s', (pathname, language, path) => {
  expect(splitAddress(pathname)).toEqual({ language, path });
});

test('a page’s address in a language', () => {
  expect(addressOf('/', 'en')).toBe('/');
  expect(addressOf('/contact', 'en')).toBe('/contact');
  expect(addressOf('/', 'vi')).toBe('/vi');
  expect(addressOf('/contact', 'vi')).toBe('/vi/contact');
});
