import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { CODE_ALPHABET } from './alphabet';
import { randomBytes } from './bytes';
import {
  type CheckCodeInput,
  checkCode,
  codeFromDigest,
  commitmentMatches,
  generateOwnerNonce,
  keyCommitment,
} from './joining';

/** 32 bytes that all have the value `n`: fixed inputs, so no test can flake. */
const fixed = (n: number): Uint8Array<ArrayBuffer> =>
  new Uint8Array(32).fill(n);

const BASE: CheckCodeInput = {
  clipboardId: 'clip-1',
  ownerPublicKey: fixed(1),
  memberPublicKey: fixed(2),
  ownerNonce: fixed(3),
};
const SIGNING_KEYS = { owner: fixed(4), member: fixed(5) };

const CODE_FORMAT = /^[0-9A-HJKMNP-TV-Z]{4}$/;

test('the code alphabet is Crockford base32: 32 distinct characters, no I, L, O or U', () => {
  expect(CODE_ALPHABET).toBe('0123456789ABCDEFGHJKMNPQRSTVWXYZ');
  expect(CODE_ALPHABET).toHaveLength(32);
  expect(new Set(CODE_ALPHABET).size).toBe(32);
  for (const excluded of 'ILOU') {
    expect(CODE_ALPHABET).not.toContain(excluded);
  }
});

test('codeFromDigest takes the first 20 bits, 5 at a time from the highest', () => {
  expect(codeFromDigest(new Uint8Array([0x00, 0x00, 0x00]))).toBe('0000');
  expect(codeFromDigest(new Uint8Array([0xff, 0xff, 0xf0]))).toBe('ZZZZ');
  expect(codeFromDigest(new Uint8Array([0x08, 0x42, 0x10]))).toBe('1111');
});

test('codeFromDigest ignores everything after the first 20 bits', () => {
  // The low 4 bits of the third byte and all later bytes are not used.
  expect(codeFromDigest(new Uint8Array([0x08, 0x42, 0x1f, 0xff, 0xff]))).toBe(
    '1111',
  );
  expect(codeFromDigest(new Uint8Array([0x08, 0x42, 0x10, 0xff]))).toBe('1111');
});

test('codeFromDigest throws for a digest shorter than 3 bytes', () => {
  expect(() => codeFromDigest(new Uint8Array(2))).toThrow(RangeError);
  expect(() => codeFromDigest(new Uint8Array(0))).toThrow(RangeError);
});

test('the commitment is SHA-256(label ‖ clipboard ID ‖ key) and matches only that key', async () => {
  const key = randomBytes(32);
  const c = await keyCommitment('clip-1', key);
  expect(c).toHaveLength(32);
  expect(c).toEqual(
    new Uint8Array(
      createHash('sha256')
        .update('clipboard.now commit v1clip-1')
        .update(key)
        .digest(),
    ),
  );
  expect(await commitmentMatches(c, 'clip-1', key)).toBe(true);
  expect(await commitmentMatches(c, 'clip-1', randomBytes(32))).toBe(false);
  expect(await commitmentMatches(c, 'clip-2', key)).toBe(false);
});

test('the commitment takes the clipboard ID as UTF-8', async () => {
  const key = fixed(9);
  const c = await keyCommitment('clip-é-日本', key);
  expect(c).toEqual(
    new Uint8Array(
      createHash('sha256')
        .update(Buffer.from('clipboard.now commit v1clip-é-日本', 'utf8'))
        .update(key)
        .digest(),
    ),
  );
});

test('a commitment of the wrong length never matches', async () => {
  const key = fixed(9);
  const c = await keyCommitment('clip-1', key);
  expect(await commitmentMatches(c.slice(0, 31), 'clip-1', key)).toBe(false);
  expect(await commitmentMatches(new Uint8Array(33), 'clip-1', key)).toBe(
    false,
  );
  expect(await commitmentMatches(new Uint8Array(0), 'clip-1', key)).toBe(false);
});

test('a key of the wrong length throws on commit and just fails to match', async () => {
  const good = fixed(9);
  const c = await keyCommitment('clip-1', good);
  for (const length of [0, 31, 33, 64]) {
    const bad = new Uint8Array(length);
    await expect(keyCommitment('clip-1', bad)).rejects.toThrow(
      new RangeError('Invalid public key'),
    );
    // Returns false and does not throw.
    expect(await commitmentMatches(c, 'clip-1', bad)).toBe(false);
  }
});

test('a key changed after the call starts does not change the commitment', async () => {
  const key = fixed(9);
  const expected = await keyCommitment('clip-1', fixed(9));
  const pending = keyCommitment('clip-1', key);
  key.fill(0);
  expect(await pending).toEqual(expected);

  const commitment = await keyCommitment('clip-1', fixed(9));
  const matchKey = fixed(9);
  const matching = commitmentMatches(commitment, 'clip-1', matchKey);
  matchKey.fill(0);
  expect(await matching).toBe(true);
});

test('an owner nonce is 32 random bytes', () => {
  const a = generateOwnerNonce();
  const b = generateOwnerNonce();
  expect(a).toHaveLength(32);
  expect(b).toHaveLength(32);
  expect(a).not.toEqual(b);
});

test('the check code is 4 characters from the alphabet', async () => {
  expect(await checkCode(BASE)).toMatch(CODE_FORMAT);
  expect(await checkCode({ ...BASE, signingKeys: SIGNING_KEYS })).toMatch(
    CODE_FORMAT,
  );
});

test('the check code is the first 20 bits of SHA-256(label ‖ ID ‖ keys ‖ nonce [‖ signing keys])', async () => {
  // Worked out with node:crypto and a bit-string extraction of its own, so it
  // shares no code with the implementation.
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const expectedCode = (input: CheckCodeInput): string => {
    const hash = createHash('sha256')
      .update(Buffer.from('clipboard.now confirm v1' + input.clipboardId))
      .update(input.ownerPublicKey)
      .update(input.memberPublicKey)
      .update(input.ownerNonce);
    if (input.signingKeys) {
      hash.update(input.signingKeys.owner).update(input.signingKeys.member);
    }
    const bits = Array.from(hash.digest().subarray(0, 3))
      .map((byte) => byte.toString(2).padStart(8, '0'))
      .join('')
      .slice(0, 20);
    return bits
      .match(/.{5}/g)!
      .map((group) => alphabet[parseInt(group, 2)])
      .join('');
  };

  const withKeys = { ...BASE, signingKeys: SIGNING_KEYS };
  expect(await checkCode(BASE)).toBe(expectedCode(BASE));
  expect(await checkCode(withKeys)).toBe(expectedCode(withKeys));
  // Other inputs too, so a code that happens to coincide can't pass.
  for (let n = 10; n < 20; n++) {
    const input: CheckCodeInput = {
      clipboardId: `clip-${n}`,
      ownerPublicKey: fixed(n),
      memberPublicKey: fixed(n + 20),
      ownerNonce: fixed(n + 40),
      signingKeys:
        n % 2 === 0
          ? { owner: fixed(n + 60), member: fixed(n + 80) }
          : undefined,
    };
    expect(await checkCode(input)).toBe(expectedCode(input));
  }
});

test('the check code changes with every input, including the nonce and signing keys', async () => {
  const code = await checkCode(BASE);
  expect(code).toMatch(CODE_FORMAT);
  expect(await checkCode({ ...BASE })).toBe(code);

  // Each changed input gives another code. The inputs are fixed bytes, so these
  // codes are fixed too, and any of the 2^-20 collisions would show up at once.
  const changed: Record<string, CheckCodeInput> = {
    clipboardId: { ...BASE, clipboardId: 'clip-2' },
    ownerPublicKey: { ...BASE, ownerPublicKey: fixed(11) },
    memberPublicKey: { ...BASE, memberPublicKey: fixed(12) },
    ownerNonce: { ...BASE, ownerNonce: fixed(13) },
    signingKeys: { ...BASE, signingKeys: SIGNING_KEYS },
  };
  for (const [name, input] of Object.entries(changed)) {
    expect(await checkCode(input), name).not.toBe(code);
  }

  // With signing keys, each of the two keys counts as well.
  const withKeys = await checkCode({ ...BASE, signingKeys: SIGNING_KEYS });
  expect(
    await checkCode({
      ...BASE,
      signingKeys: { ...SIGNING_KEYS, owner: fixed(14) },
    }),
  ).not.toBe(withKeys);
  expect(
    await checkCode({
      ...BASE,
      signingKeys: { ...SIGNING_KEYS, member: fixed(15) },
    }),
  ).not.toBe(withKeys);
});

test('the owner and member keys are not interchangeable in the check code', async () => {
  const swapped = {
    ...BASE,
    ownerPublicKey: BASE.memberPublicKey,
    memberPublicKey: BASE.ownerPublicKey,
  };
  expect(await checkCode(swapped)).not.toBe(await checkCode(BASE));
});

test('a check code rejects keys and nonces that are not 32 bytes', async () => {
  const invalid = new RangeError('Invalid check code input');
  for (const length of [0, 31, 33]) {
    const bad = new Uint8Array(length);
    for (const input of [
      { ...BASE, ownerPublicKey: bad },
      { ...BASE, memberPublicKey: bad },
      { ...BASE, ownerNonce: bad },
      { ...BASE, signingKeys: { owner: bad, member: fixed(5) } },
      { ...BASE, signingKeys: { owner: fixed(4), member: bad } },
    ]) {
      await expect(checkCode(input)).rejects.toThrow(invalid);
    }
  }
});

test('a check code input changed after the call starts does not change the code', async () => {
  const expected = await checkCode({ ...BASE, signingKeys: SIGNING_KEYS });
  const input: CheckCodeInput = {
    clipboardId: 'clip-1',
    ownerPublicKey: fixed(1),
    memberPublicKey: fixed(2),
    ownerNonce: fixed(3),
    signingKeys: { owner: fixed(4), member: fixed(5) },
  };
  const pending = checkCode(input);
  input.ownerPublicKey.fill(0);
  input.memberPublicKey.fill(0);
  input.ownerNonce.fill(0);
  input.signingKeys!.owner.fill(0);
  input.signingKeys!.member.fill(0);
  expect(await pending).toBe(expected);
});
