import { randomBytes } from '@clipboard/crypto';

/**
 * The names a browser device starts with, since a browser can't tell us a real one. They are shown
 * in public UI, so each is one English fruit word in sentence case, and none is also a brand
 * (so no Apple, Blackberry, Orange or Raspberry). Names are unique here, but two devices can still
 * draw the same one: a name only helps a person tell their own devices apart, it is not an ID.
 */
export const FRUIT_NAMES: readonly string[] = Object.freeze([
  'Mango',
  'Kiwi',
  'Plum',
  'Lychee',
  'Papaya',
  'Apricot',
  'Banana',
  'Blueberry',
  'Cantaloupe',
  'Cherry',
  'Clementine',
  'Coconut',
  'Cranberry',
  'Currant',
  'Damson',
  'Durian',
  'Elderberry',
  'Fig',
  'Gooseberry',
  'Grape',
  'Grapefruit',
  'Guava',
  'Jackfruit',
  'Kumquat',
  'Lemon',
  'Loquat',
  'Melon',
  'Mulberry',
  'Nectarine',
  'Olive',
  'Passionfruit',
  'Peach',
  'Pear',
  'Persimmon',
  'Pineapple',
  'Pomegranate',
  'Pomelo',
  'Quince',
  'Rambutan',
  'Satsuma',
  'Starfruit',
  'Tamarind',
  'Tangerine',
  'Watermelon',
]);

/** Bytes drawn per attempt: a big-endian 16-bit number. */
const DRAW_BYTES = 2;

/** Numbers a draw can give: 0 to 65535. */
const DRAW_RANGE = 1 << 16;

/**
 * Most draws one name may take. A draw is thrown away with a probability under 1 in 1000, so a
 * working source never comes near this; it only stops a source that always gives a value that is
 * thrown away (a fixed one in a test, say) from looping forever.
 */
const MAX_DRAWS = 64;

/**
 * A random fruit name from `FRUIT_NAMES`, every name equally likely.
 *
 * It reads 2 random bytes as a big-endian number and takes the name at that number modulo the list
 * length. That alone would favour the first names whenever the length doesn't divide 65536, so a
 * number at or above the largest multiple of the length below 65536 is thrown away and drawn
 * again (rejection sampling), which leaves every name the same count of numbers.
 *
 * `random(n)` must return `n` random bytes. It defaults to `crypto.getRandomValues`, and tests can
 * inject a fixed source.
 */
export function randomFruitName(
  random: (n: number) => Uint8Array = randomBytes,
): string {
  const count = FRUIT_NAMES.length;
  const limit = DRAW_RANGE - (DRAW_RANGE % count);
  for (let draw = 0; draw < MAX_DRAWS; draw++) {
    const bytes = random(DRAW_BYTES);
    if (bytes.length < DRAW_BYTES)
      throw new Error('random source returned too few bytes');
    // Big-endian (the default of getUint16): the first byte holds the high bits.
    const value = new DataView(
      bytes.buffer,
      bytes.byteOffset,
      DRAW_BYTES,
    ).getUint16(0);
    if (value < limit) {
      const name = FRUIT_NAMES[value % count];
      if (name === undefined) break; // Unreachable: the index is below the length.
      return name;
    }
  }
  throw new Error('random source never returned a usable value');
}
