import { expect, test } from 'vitest';
import {
  bytesEqual,
  concatBytes,
  fromBase64Url,
  randomBytes,
  toBase32Lower,
  toBase64Url,
  utf8,
} from './bytes.js';

test('base32 matches RFC 4648 lowercase without padding', () => {
  expect(toBase32Lower(utf8('foobar'))).toBe('mzxw6ytboi');
  expect(toBase32Lower(new Uint8Array(0))).toBe('');
});

test('base32 matches every RFC 4648 test vector', () => {
  const vectors: Record<string, string> = {
    f: 'my',
    fo: 'mzxq',
    foo: 'mzxw6',
    foob: 'mzxw6yq',
    fooba: 'mzxw6ytb',
    foobar: 'mzxw6ytboi',
  };
  for (const [input, expected] of Object.entries(vectors)) {
    expect(toBase32Lower(utf8(input))).toBe(expected);
  }
});

test('base64url round-trips', () => {
  const b = randomBytes(33);
  expect(fromBase64Url(toBase64Url(b))).toEqual(b);
});

test('base64url uses the URL alphabet and no padding', () => {
  const b = new Uint8Array([0xfb, 0xff, 0xfe, 0x01]);
  expect(toBase64Url(b)).toBe('-__-AQ');
  expect(fromBase64Url('-__-AQ')).toEqual(b);
  expect(toBase64Url(new Uint8Array(0))).toBe('');
});

test('base64url rejects anything else', () => {
  expect(() => fromBase64Url('ab+/')).toThrow('Invalid base64url');
  expect(() => fromBase64Url('abc=')).toThrow('Invalid base64url');
  expect(() => fromBase64Url('a')).toThrow('Invalid base64url');
});

test('concatBytes joins parts in order', () => {
  expect(
    concatBytes(new Uint8Array([1, 2]), new Uint8Array(0), new Uint8Array([3])),
  ).toEqual(new Uint8Array([1, 2, 3]));
  expect(concatBytes()).toEqual(new Uint8Array(0));
});

test('bytesEqual compares length and every byte', () => {
  expect(bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
  expect(bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(
    false,
  );
  expect(bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1]))).toBe(false);
  expect(bytesEqual(new Uint8Array(0), new Uint8Array(0))).toBe(true);
});

test('randomBytes returns the requested length and differs per call', () => {
  expect(randomBytes(0)).toHaveLength(0);
  expect(randomBytes(32)).toHaveLength(32);
  expect(bytesEqual(randomBytes(32), randomBytes(32))).toBe(false);
});
