import { describe, expect, test } from 'vitest';
import type { NewItem } from '../types.js';
import { encryptedSizeOf, outgoing } from './outgoing.js';

/*
 * The exact encrypted size an item will have, which the start checks against
 * max_item_size before any clipboard is made: the same as its stand-in's.
 */

describe('encryptedSizeOf', () => {
  test.each([
    ['ASCII', 'Boarding at gate 12'],
    ['two-, three- and four-byte characters', 'é € 😀'],
    ['a lone surrogate, encoded as U+FFFD', 'a\uD800b'],
    ['nothing', ''],
  ])('a text with %s: as its stand-in says', (_, text) => {
    for (const kind of ['text', 'secret'] as const) {
      const n: NewItem = { kind, text };
      expect(encryptedSizeOf(n)).toBe(
        outgoing('local:1', 'c', undefined, n, 0).size,
      );
    }
  });

  test('a file: as its stand-in says', () => {
    const n: NewItem = {
      kind: 'file',
      file: new File([new Uint8Array(70_000)], 'a.bin'),
    };
    expect(encryptedSizeOf(n)).toBe(
      outgoing('local:1', 'c', undefined, n, 0).size,
    );
    expect(encryptedSizeOf(n)).toBeGreaterThan(70_000);
  });
});
