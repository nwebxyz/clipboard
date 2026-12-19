const BASE32_LOWER = 'abcdefghijklmnopqrstuvwxyz234567';
const BASE64URL = /^[A-Za-z0-9_-]*$/;

/**
 * Joins byte strings end to end (the `‖` in the docs). */
export function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const part of parts) {
    total += part.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** UTF-8 bytes of a string. */
export function utf8(s: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(s);
}

/** RFC 4648 base32 in lowercase, without padding. */
export function toBase32Lower(b: Uint8Array): string {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of b) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_LOWER[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) {
    out += BASE32_LOWER[(buffer << (5 - bits)) & 31];
  }
  return out;
}

/** RFC 4648 base64url, without padding. */
export function toBase64Url(b: Uint8Array): string {
  let binary = '';
  for (const byte of b) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/** Reads unpadded base64url. Throws on anything else. */
export function fromBase64Url(s: string): Uint8Array<ArrayBuffer> {
  if (!BASE64URL.test(s) || s.length % 4 === 1) {
    throw new Error('Invalid base64url');
  }
  const base64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Compares two byte strings without stopping at the first difference, so the
 * time taken doesn't reveal where they differ.
 */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

/** `n` random bytes from the platform CSPRNG (at most 65536 per call). */
export function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(n));
}
