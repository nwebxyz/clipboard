import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  DEVICE_NAME_MAX_LENGTH,
  DEVICE_NAME_MIN_LENGTH,
} from '@clipboard/config';
import { FRUIT_NAMES, randomFruitName, uniqueFruitName } from './names';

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
    if (65536 % count === 0) {
      return;
    }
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

describe('uniqueFruitName', () => {
  /** A source that gives `values` in turn, two bytes each, and records every draw's size. */
  function source(...values: number[]) {
    const sizes: number[] = [];
    const random = (n: number) => {
      const value = values[sizes.length];
      sizes.push(n);
      if (value === undefined) {
        throw new Error('drew too often');
      }
      return twoBytes(value);
    };
    return { random, sizes };
  }

  test('keeps a name nobody has, without drawing', () => {
    const s = source();
    expect(uniqueFruitName('Mango', ['Kiwi', "Sam's iPhone"], s.random)).toBe(
      'Mango',
    );
    expect(s.sizes).toEqual([]);
  });

  test('draws again when another device has the name', () => {
    const s = source(2);
    expect(uniqueFruitName('Mango', ['Kiwi', 'Mango'], s.random)).toBe('Plum');
    expect(s.sizes).toEqual([2]);
  });

  test('a name is taken whatever its case and the spaces around it', () => {
    const s = source(1);
    expect(uniqueFruitName('Mango', ['  mANGO '], s.random)).toBe('Kiwi');
  });

  test('a name that only starts with the drawn one does not take it', () => {
    const s = source();
    expect(uniqueFruitName('Mango', ['Mango 2', 'Mangosteen'], s.random)).toBe(
      'Mango',
    );
  });

  test('skips a new draw that is taken too', () => {
    const s = source(1, 2);
    expect(uniqueFruitName('Mango', ['Mango', 'Kiwi'], s.random)).toBe('Plum');
    expect(s.sizes).toEqual([2, 2]);
  });

  test('draws again at most 3 times, then adds a number to the last fruit drawn', () => {
    // As a fourth draw, 4 would be Papaya, which is free: the number comes instead.
    const s = source(1, 2, 3, 4);
    expect(
      uniqueFruitName('Mango', ['Mango', 'Kiwi', 'Plum', 'Lychee'], s.random),
    ).toBe('Lychee 4');
    expect(s.sizes).toEqual([2, 2, 2, 2]);
  });

  test('the number is 0 to 999, read without modulo bias', () => {
    const numbered = (value: number, ...more: number[]) =>
      uniqueFruitName(
        'Mango',
        ['Mango'],
        source(0, 0, 0, value, ...more).random,
      );
    expect(numbered(0)).toBe('Mango 0');
    expect(numbered(999)).toBe('Mango 999');
    expect(numbered(1000)).toBe('Mango 0');
    // 65000 is the largest multiple of 1000 in 16 bits: from there up, drawn again.
    expect(numbered(64999)).toBe('Mango 999');
    expect(numbered(65000, 7)).toBe('Mango 7');
  });

  test('never adds a number that makes a name already taken', () => {
    const s = source(0, 0, 0, 0);
    expect(
      uniqueFruitName('Mango', ['Mango', 'Mango 0', 'mango 1'], s.random),
    ).toBe('Mango 2');
  });

  test('every name it can give has 1 to 64 characters', () => {
    // The shortest name it gives is a fruit alone; the longest, a fruit with 999.
    FRUIT_NAMES.forEach((fruit, index) => {
      // Every fruit taken, so the last draw gets the longest number.
      const name = uniqueFruitName(
        fruit,
        FRUIT_NAMES,
        source(index, index, index, 999).random,
      );
      expect(name).toBe(`${fruit} 999`);
      expect([...fruit].length).toBeGreaterThanOrEqual(DEVICE_NAME_MIN_LENGTH);
      expect([...name].length).toBeLessThanOrEqual(DEVICE_NAME_MAX_LENGTH);
    });
  });

  test('with a real random source, never gives a name that is taken', () => {
    // Every fruit, and every fruit with 0 to 997: only 998 and 999 are left.
    const taken = [...FRUIT_NAMES];
    for (const fruit of FRUIT_NAMES) {
      for (let n = 0; n < 998; n++) {
        taken.push(`${fruit} ${n}`);
      }
    }
    for (let i = 0; i < 20; i++) {
      const [fruit, number] = uniqueFruitName('Mango', taken).split(' ');
      expect(FRUIT_NAMES).toContain(fruit);
      expect(['998', '999']).toContain(number);
    }
  });
});
