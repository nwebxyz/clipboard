import { CODE_ALPHABET } from '@clipboard/crypto';
import { afterEach, expect, test, vi } from 'vitest';
import {
  CODE_LENGTH,
  codeFromLink,
  codeLink,
  formatCode,
  generateCode,
  normalizeCode,
  parseCodeInput,
} from './codes';

afterEach(() => {
  vi.restoreAllMocks();
});

/** Four bytes that carry `indices` (six 5-bit symbol indices) in their first 30 bits. */
function bytesFor(indices: readonly number[]): Uint8Array {
  let value = 0n;
  for (const index of indices) {
    value = (value << 5n) | BigInt(index);
  }
  value <<= 2n;
  return Uint8Array.of(
    Number((value >> 24n) & 0xffn),
    Number((value >> 16n) & 0xffn),
    Number((value >> 8n) & 0xffn),
    Number(value & 0xffn),
  );
}

test('a code is six symbols long', () => {
  expect(CODE_LENGTH).toBe(6);
});

test.each([
  ['7q4-kx9', '7Q4KX9'],
  [' 7Q4 KX9 ', '7Q4KX9'],
  ['ABC-000', 'ABC000'],
  ['abc-ooo', 'ABC000'],
  ['1il-000', '111000'],
  ['ABC-00U', null],
  ['ABC-00', null],
  ['ABC-0000', null],
  ['', null],
])('normalizeCode(%j) = %j', (input, out) =>
  expect(normalizeCode(input)).toBe(out),
);

test.each([
  ['a tab and a newline between symbols', '7Q4\tKX\n9', '7Q4KX9'],
  ['dashes and spaces anywhere', '-7 Q-4 KX-9-', '7Q4KX9'],
  ['eight symbols split by a space', '0123 4567', null],
  ['a dotless i, which upper-cases to I', 'ıl-000', null],
  ['a long s, which upper-cases to S', 'ſBC-000', null],
  ['a full-width letter', 'ＡＢＣ-000', null],
  ['a symbol outside the alphabet', 'ABC-00!', null],
  ['a pasted link', 'https://clipboard.now/#7Q4-KX9', null],
  ['only separators', ' - - ', null],
])('normalizeCode rejects or maps loose input: %s', (_name, input, out) => {
  expect(normalizeCode(input)).toBe(out);
});

test('normalizeCode accepts every symbol of the alphabet', () => {
  for (const symbol of CODE_ALPHABET) {
    expect(normalizeCode(symbol.repeat(CODE_LENGTH))).toBe(
      symbol.repeat(CODE_LENGTH),
    );
    expect(normalizeCode(symbol.toLowerCase().repeat(CODE_LENGTH))).toBe(
      symbol.repeat(CODE_LENGTH),
    );
  }
});

test('formatCode and links', () => {
  expect(formatCode('7Q4KX9')).toBe('7Q4-KX9');
  expect(codeLink('https://clipboard.now', '7Q4KX9')).toBe(
    'https://clipboard.now/#7Q4-KX9',
  );
  expect(codeFromLink('https://clipboard.now/#7q4-kx9')).toBe('7Q4KX9');
  expect(codeFromLink('#7Q4KX9')).toBe('7Q4KX9');
  expect(codeFromLink('https://clipboard.now/')).toBeNull();
});

test('codeLink does not double the slash after the origin', () => {
  expect(codeLink('https://clipboard.now/', '7Q4KX9')).toBe(
    'https://clipboard.now/#7Q4-KX9',
  );
});

test('codeFromLink rejects a fragment that is not a whole code', () => {
  expect(codeFromLink('https://clipboard.now/#')).toBeNull();
  expect(codeFromLink('https://clipboard.now/#7Q4-KX')).toBeNull();
  expect(codeFromLink('https://clipboard.now/#7Q4-KXU')).toBeNull();
  expect(codeFromLink('https://clipboard.now/#7Q4-KX9?x=1')).toBeNull();
  expect(codeFromLink('7Q4KX9')).toBeNull();
});

test('a link built from a code gives the same code back', () => {
  expect(codeFromLink(codeLink('https://clipboard.now', 'ABC000'))).toBe(
    'ABC000',
  );
});

test('parseCodeInput takes a code or a pasted link', () => {
  expect(parseCodeInput('https://example.test/#abc-000')).toBe('ABC000');
  expect(parseCodeInput('abc 000')).toBe('ABC000');
  expect(parseCodeInput('https://example.test/')).toBeNull();
});

test('parseCodeInput takes a bare fragment', () => {
  expect(parseCodeInput('#abc-000')).toBe('ABC000');
});

test('parseCodeInput rejects what is neither a code nor a link to one', () => {
  expect(parseCodeInput('')).toBeNull();
  expect(parseCodeInput('https://example.test/#abc-00U')).toBeNull();
  expect(parseCodeInput('https://example.test/abc-000')).toBeNull();
  expect(parseCodeInput('abc-000 and more')).toBeNull();
});

test('generateCode uses the alphabet and is uniform per symbol', () => {
  const zeros = generateCode(() => new Uint8Array(8));
  expect(zeros).toBe('000000');
  expect(generateCode()).toMatch(/^[0-9A-HJKMNP-TV-Z]{6}$/);
});

test('generateCode asks for four bytes and reads 5 bits per symbol, high bits first', () => {
  const request = vi.fn((n: number) => {
    expect(n).toBe(4);
    return Uint8Array.of(0xff, 0xff, 0xff, 0xff);
  });
  expect(generateCode(request)).toBe('ZZZZZZ');
  expect(request).toHaveBeenCalledTimes(1);

  expect(generateCode(() => bytesFor([1, 2, 3, 4, 5, 6]))).toBe('123456');
  expect(generateCode(() => bytesFor([31, 0, 31, 0, 31, 0]))).toBe('Z0Z0Z0');
  // The top bit of the first byte is the top bit of the first symbol.
  expect(generateCode(() => Uint8Array.of(0x80, 0, 0, 0))).toBe('G00000');
});

test('generateCode: every symbol index at every position maps to exactly one symbol', () => {
  for (let position = 0; position < CODE_LENGTH; position++) {
    const seen = new Set<string>();
    for (let index = 0; index < CODE_ALPHABET.length; index++) {
      const indices = [0, 0, 0, 0, 0, 0];
      indices[position] = index;
      const code = generateCode(() => bytesFor(indices));
      expect(code[position]).toBe(CODE_ALPHABET[index]);
      expect(normalizeCode(code)).toBe(code);
      seen.add(code);
    }
    // 32 inputs, 32 different codes: no symbol is favoured and none is skipped.
    expect(seen.size).toBe(CODE_ALPHABET.length);
  }
});

test('generateCode ignores the two spare bits, so no symbol is favoured', () => {
  const base = bytesFor([9, 8, 7, 6, 5, 4]);
  const codes = new Set<string>();
  for (let spare = 0; spare < 4; spare++) {
    const bytes = Uint8Array.from(base);
    bytes[3] = (bytes[3] ?? 0) | spare;
    codes.add(generateCode(() => bytes));
  }
  expect(codes.size).toBe(1);
});

test('generateCode refuses a random source that gives too few bytes', () => {
  expect(() => generateCode(() => new Uint8Array(3))).toThrow('random source');
});

test('generateCode draws from the platform CSPRNG by default', () => {
  const spy = vi.spyOn(globalThis.crypto, 'getRandomValues');
  const code = generateCode();
  expect(spy).toHaveBeenCalledTimes(1);
  expect(spy.mock.calls[0]?.[0]).toHaveProperty('length', 4);
  expect(normalizeCode(code)).toBe(code);
});
