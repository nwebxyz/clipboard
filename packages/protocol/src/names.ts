import { randomBytes } from '@clipboard/crypto';

/**
 * The names a browser device starts with, since a browser can't tell us a real one. They are shown
 * in public UI, so each is one English fruit word in sentence case, and none is also a brand
 * (so no Apple, Blackberry, Orange or Raspberry). Names are unique here. A new device draws one,
 * then draws again if a device it can see has it (`uniqueFruitName`), so devices on one network or
 * one account rarely share one; devices that can't see each other still may. A name only helps a
 * person tell devices apart: it is not an ID.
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
 * Most draws one random number may take. For the counts drawn here (at most 1000), a draw is thrown
 * away with a probability under 1 in 50, so a working source never comes near this; it only stops a
 * source that always gives a value that is thrown away (a fixed one in a test, say) from looping
 * forever.
 */
const MAX_DRAWS = 64;

/**
 * How many times a new device draws again when the name it drew is taken, before it adds a number
 * to the last one (docs/devices.md, "A new device's name").
 */
const REDRAWS = 3;

/** The numbers a name can get after its fruit when every draw is taken: 0 to 999. */
const NUMBERS = 1000;

/**
 * A random whole number from 0 to `count - 1` (at most 65536), every one equally likely.
 *
 * It reads 2 random bytes as a big-endian number and takes it modulo `count`. That alone would
 * favour the low numbers whenever `count` doesn't divide 65536, so a number at or above the largest
 * multiple of `count` below 65536 is thrown away and drawn again (rejection sampling), which leaves
 * every result the same count of numbers.
 */
function randomBelow(count: number, random: (n: number) => Uint8Array): number {
  const limit = DRAW_RANGE - (DRAW_RANGE % count);
  for (let draw = 0; draw < MAX_DRAWS; draw++) {
    const bytes = random(DRAW_BYTES);
    if (bytes.length < DRAW_BYTES) {
      throw new Error('random source returned too few bytes');
    }
    // Big-endian (the default of getUint16): the first byte holds the high bits.
    const value = new DataView(
      bytes.buffer,
      bytes.byteOffset,
      DRAW_BYTES,
    ).getUint16(0);
    if (value < limit) {
      return value % count;
    }
  }
  throw new Error('random source never returned a usable value');
}

/**
 * A random fruit name from `FRUIT_NAMES`, every name equally likely: the name at a random index
 * (`randomBelow`, 2 random bytes a draw).
 *
 * `random(n)` must return `n` random bytes. It defaults to `crypto.getRandomValues`, and tests can
 * inject a fixed source.
 */
export function randomFruitName(
  random: (n: number) => Uint8Array = randomBytes,
): string {
  const name = FRUIT_NAMES[randomBelow(FRUIT_NAMES.length, random)];
  // Unreachable: the index is below the length.
  if (name === undefined) {
    throw new Error('no fruit name at that index');
  }
  return name;
}

/** How names are compared: trimmed, ignoring case, as a person reading a list would. */
function comparable(name: string): string {
  return name.trim().toLowerCase();
}

/**
 * The name a new device takes, given the name it just drew and the names of the devices it can see
 * (docs/devices.md, "A new device's name"). `drawn` when no name in `taken` is the same, compared
 * trimmed and ignoring case. Otherwise it draws again (`randomFruitName`), up to 3 times, skipping
 * a name that is taken; when all 3 are taken, it adds a random number from 0 to 999 to the last
 * fruit drawn, after a space ("Banana 12"), only one that makes a name nobody has (any, should all
 * 1000 be taken). With `drawn` from `FRUIT_NAMES`, every name it gives has 3 to 16 characters,
 * within the device name limits (`DEVICE_NAME_MIN_LENGTH` to `DEVICE_NAME_MAX_LENGTH`).
 *
 * `random(n)` must return `n` random bytes, as for `randomFruitName`.
 */
export function uniqueFruitName(
  drawn: string,
  taken: Iterable<string>,
  random: (n: number) => Uint8Array = randomBytes,
): string {
  const names = new Set<string>();
  for (const name of taken) {
    names.add(comparable(name));
  }
  const free = (name: string) => !names.has(comparable(name));
  if (free(drawn)) {
    return drawn;
  }
  let fruit = drawn;
  for (let draw = 0; draw < REDRAWS; draw++) {
    fruit = randomFruitName(random);
    if (free(fruit)) {
      return fruit;
    }
  }
  // A random free number is a random number drawn again until its name is free, in one draw.
  const numbers = [...Array(NUMBERS).keys()];
  const usable = numbers.filter((n) => free(`${fruit} ${n}`));
  const from = usable.length > 0 ? usable : numbers;
  return `${fruit} ${from[randomBelow(from.length, random)]}`;
}
