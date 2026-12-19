import { CODE_ALPHABET, randomBytes } from '@clipboard/crypto';

/** Symbols in a clipboard code. */
export const CODE_LENGTH = 6;

/** Bits one symbol carries: the alphabet has 32 symbols. */
const BITS_PER_SYMBOL = 5;

/** Bytes drawn per code: 4 bytes give 32 bits, of which the first 30 are used. */
const RANDOM_BYTES = 4;

/**
 * A new random clipboard code: 6 symbols from `CODE_ALPHABET`, in canonical form
 * (upper-case, no separator).
 *
 * It takes 30 bits from 4 random bytes, 5 bits per symbol. 32 symbols divide 2^5 exactly, so
 * every symbol is equally likely and there is no modulo bias. The two spare bits are ignored.
 *
 * `random(n)` must return `n` random bytes. It defaults to `crypto.getRandomValues`, and tests
 * can inject a fixed source. Nothing stops two calls from returning the same code, so a caller
 * that needs a free code checks it against the codes in use.
 */
export function generateCode(
  random: (n: number) => Uint8Array = randomBytes,
): string {
  const bytes = random(RANDOM_BYTES);
  if (bytes.length < RANDOM_BYTES) {
    throw new Error('random source returned too few bytes');
  }
  // Big-endian and unsigned: the first byte holds the highest bits, so symbol 0 reads them first.
  const bits = new DataView(
    bytes.buffer,
    bytes.byteOffset,
    RANDOM_BYTES,
  ).getUint32(0);
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    const shift = 32 - BITS_PER_SYMBOL * (i + 1);
    code += CODE_ALPHABET[(bits >>> shift) & (CODE_ALPHABET.length - 1)];
  }
  return code;
}

/**
 * The canonical form of a code typed or pasted by a person, or `null` when it isn't a whole code.
 *
 * Upper-cases, drops whitespace and `-`, reads `O` as `0` and `I` or `L` as `1`, then requires
 * exactly 6 symbols from `CODE_ALPHABET`. `U` is not a look-alike of anything and fails, like
 * every other character outside the alphabet. Only ASCII letters and digits count, so characters
 * that merely upper-case to a letter (such as a dotless `ı`) are rejected rather than half-accepted.
 */
export function normalizeCode(input: string): string | null {
  const stripped = input.replace(/[\s-]+/g, '');
  if (!/^[0-9A-Za-z]+$/.test(stripped)) {
    return null;
  }
  const code = stripped.toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1');
  if (code.length !== CODE_LENGTH) {
    return null;
  }
  for (const symbol of code) {
    if (!CODE_ALPHABET.includes(symbol)) {
      return null;
    }
  }
  return code;
}

/** A canonical code as shown to people: `7Q4KX9` becomes `7Q4-KX9`. */
export function formatCode(code: string): string {
  return `${code.slice(0, 3)}-${code.slice(3)}`;
}

/** The clipboard link for a canonical code: `https://<host>/#7Q4-KX9`. */
export function codeLink(origin: string, code: string): string {
  return `${origin.replace(/\/+$/, '')}/#${formatCode(code)}`;
}

/**
 * The canonical code in the fragment of a link (`https://<host>/#7Q4-KX9`) or in a bare hash
 * (`#7Q4-KX9`), or `null` when there is no fragment or it isn't a whole code. The host isn't
 * checked: a link is only a way to carry the code.
 */
export function codeFromLink(hrefOrHash: string): string | null {
  const hash = hrefOrHash.indexOf('#');
  if (hash < 0) {
    return null;
  }
  return normalizeCode(hrefOrHash.slice(hash + 1));
}

/** What a person gave us: a code, or a whole pasted link to one. */
export function parseCodeInput(input: string): string | null {
  return input.includes('#') ? codeFromLink(input) : normalizeCode(input);
}
