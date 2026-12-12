import { afterEach, describe, expect, test, vi } from 'vitest';
import { FRUIT_NAMES, randomFruitName } from './names.js';

afterEach(() => {
  vi.restoreAllMocks();
});

/** Two bytes that carry `value`, big-endian. */
function twoBytes(value: number): Uint8Array {
  return Uint8Array.of(value >>> 8, value & 0xff);
}

describe('FRUIT_NAMES', () => {
  test('has at least 30 names, including the ones the docs promise', () => {
    expect(FRUIT_NAMES.length).toBeGreaterThanOrEqual(30);
    for (const name of ['Mango', 'Kiwi', 'Plum', 'Lychee', 'Papaya']) {
      expect(FRUIT_NAMES).toContain(name);
    }
  });

  test('every name is one word in sentence case', () => {
    for (const name of FRUIT_NAMES) {
      expect(name).toMatch(/^[A-Z][a-z]+$/);
    }
  });

  test('no name appears twice', () => {
    expect(new Set(FRUIT_NAMES).size).toBe(FRUIT_NAMES.length);
  });

  test('no name is a brand', () => {
    // Names are shown in public UI, so a name that is also a company or product is left out.
    for (const brand of ['Apple', 'Blackberry', 'Orange', 'Raspberry']) {
      expect(FRUIT_NAMES).not.toContain(brand);
    }
  });
});

describe('randomFruitName', () => {
  test('bytes 0, 0 pick the first name', () => {
    expect(randomFruitName(() => new Uint8Array([0, 0]))).toBe(FRUIT_NAMES[0]);
  });

  test('asks the source for two bytes', () => {
    const random = vi.fn((_n: number) => twoBytes(0));
    randomFruitName(random);
    expect(random).toHaveBeenCalledExactlyOnceWith(2);
  });

  test('reads the two bytes as a big-endian number', () => {
    // 0x0001 is index 1, whereas a little-endian reading would be 0x0100 = 256.
    expect(randomFruitName(() => new Uint8Array([0, 1]))).toBe(FRUIT_NAMES[1]);
    expect(randomFruitName(() => new Uint8Array([1, 0]))).toBe(
      FRUIT_NAMES[256 % FRUIT_NAMES.length],
    );
  });

  test('picks every name with the same probability (no modulo bias)', () => {
    const count = FRUIT_NAMES.length;
    // The largest multiple of the list length that fits in 16 bits. Values from here up are drawn again.
    const limit = 65536 - (65536 % count);
    const picked = new Map<string, number>();
    for (let value = 0; value < 65536; value++) {
      // The second draw only happens for a value that is thrown away, and it picks the first name.
      const draws = [twoBytes(value), twoBytes(0)];
      let calls = 0;
      const name = randomFruitName(() => draws[calls++]!);
      if (value < limit) {
        expect(calls).toBe(1);
        expect(name).toBe(FRUIT_NAMES[value % count]);
        picked.set(name, (picked.get(name) ?? 0) + 1);
      } else {
        expect(calls).toBe(2);
        expect(name).toBe(FRUIT_NAMES[0]);
      }
    }
    // Every accepted value counts for exactly one name, so every name gets the same number of them.
    expect(picked.size).toBe(count);
    expect(new Set(picked.values())).toEqual(new Set([limit / count]));
  });

  test('keeps drawing until a value is accepted', () => {
    const count = FRUIT_NAMES.length;
    const limit = 65536 - (65536 % count);
    // Only a list length that divides 65536 never discards anything.
    const discarded = limit < 65536 ? [twoBytes(65535), twoBytes(limit)] : [];
    const draws = [...discarded, twoBytes(2)];
    let calls = 0;
    expect(randomFruitName(() => draws[calls++]!)).toBe(FRUIT_NAMES[2]);
    expect(calls).toBe(draws.length);
  });

  test('uses crypto.getRandomValues by default', () => {
    const spy = vi
      .spyOn(globalThis.crypto, 'getRandomValues')
      .mockImplementation((array) => {
        const bytes = new Uint8Array(
          (array as Uint8Array).buffer,
          (array as Uint8Array).byteOffset,
          (array as Uint8Array).byteLength,
        );
        bytes.set([0, 3]);
        return array;
      });
    expect(randomFruitName()).toBe(FRUIT_NAMES[3]);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  test('rejects a source that returns too few bytes', () => {
    expect(() => randomFruitName(() => new Uint8Array([0]))).toThrow(
      'random source returned too few bytes',
    );
  });

  test('gives up on a source that never returns an accepted value', () => {
    const count = FRUIT_NAMES.length;
    // With a list length that divides 65536 every value is accepted, so there is nothing to give up on.
    if (65536 % count === 0) return;
    expect(() => randomFruitName(() => twoBytes(65535))).toThrow(
      'random source never returned a usable value',
    );
  });

  test('a real draw is always one of the names', () => {
    for (let i = 0; i < 200; i++) {
      expect(FRUIT_NAMES).toContain(randomFruitName());
    }
  });
});
