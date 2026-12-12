import { createCipheriv, createDecipheriv, hkdfSync } from 'node:crypto';
import { afterEach, expect, test, vi } from 'vitest';
import { concatBytes, utf8 } from './bytes.js';
import { generateContentKey } from './content.js';
import { DecryptError } from './errors.js';
import { generateSigningKeyPair } from './device.js';
import {
  generateClipboardKeyPair,
  importClipboardKeyPair,
  importX25519PublicKey,
} from './keys.js';
import {
  type WrapContext,
  unwrapContentKey,
  wrapContentKey,
  wrapContentKeyWithNonce,
} from './wrap.js';

// RFC 7748 section 6.1: Alice's and Bob's X25519 keys and their shared secret.
const hex = (s: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(s.match(/../g)!.map((byte) => parseInt(byte, 16)));
const ALICE_PRIVATE = hex(
  '77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a',
);
const ALICE_PUBLIC = hex(
  '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a',
);
const BOB_PRIVATE = hex(
  '5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb',
);
const BOB_PUBLIC = hex(
  'de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f',
);
const SHARED = hex(
  '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742',
);

async function setup() {
  const up = await generateClipboardKeyPair();
  const rd = await generateClipboardKeyPair();
  const ctx: WrapContext = {
    clipboardId: 'clip-1',
    uploaderPublicKey: up.publicKey,
    readerPublicKey: rd.publicKey,
  };
  return { up, rd, ctx };
}

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (e: unknown) => e,
  );
}

test('the reader unwraps what the uploader wrapped; 61 bytes', async () => {
  const { up, rd, ctx } = await setup();
  const ck = generateContentKey();
  const wrapped = await wrapContentKey(ck, up.privateKey, rd.publicKey, ctx);
  expect(wrapped).toHaveLength(61);
  expect(wrapped[0]).toBe(1);
  expect(
    await unwrapContentKey(wrapped, rd.privateKey, up.publicKey, ctx),
  ).toEqual(ck);
});

test('another reader, another clipboard or swapped roles fail', async () => {
  const { up, rd, ctx } = await setup();
  const outsider = await generateClipboardKeyPair();
  const wrapped = await wrapContentKey(
    generateContentKey(),
    up.privateKey,
    rd.publicKey,
    ctx,
  );

  const attempts: [string, () => Promise<unknown>][] = [
    [
      'another reader',
      () => unwrapContentKey(wrapped, outsider.privateKey, up.publicKey, ctx),
    ],
    [
      'another reader named in the context',
      () =>
        unwrapContentKey(wrapped, outsider.privateKey, up.publicKey, {
          ...ctx,
          readerPublicKey: outsider.publicKey,
        }),
    ],
    [
      'another clipboard',
      () =>
        unwrapContentKey(wrapped, rd.privateKey, up.publicKey, {
          ...ctx,
          clipboardId: 'clip-2',
        }),
    ],
    [
      'swapped roles',
      () =>
        unwrapContentKey(wrapped, rd.privateKey, up.publicKey, {
          clipboardId: ctx.clipboardId,
          uploaderPublicKey: rd.publicKey,
          readerPublicKey: up.publicKey,
        }),
    ],
  ];
  for (const [, attempt] of attempts) {
    const failure = await failureOf(attempt());
    expect(failure).toBeInstanceOf(DecryptError);
    expect((failure as DecryptError).message).toBe("Couldn't decrypt");
  }
});

test('clipboard private keys are not extractable', async () => {
  expect((await generateClipboardKeyPair()).privateKey.extractable).toBe(false);
});

test('a clipboard public key is 32 raw bytes and can be imported', async () => {
  const pair = await generateClipboardKeyPair();
  expect(pair.publicKey).toHaveLength(32);
  expect((await importX25519PublicKey(pair.publicKey)).type).toBe('public');
  await expect(importX25519PublicKey(new Uint8Array(31))).rejects.toThrow(
    new RangeError('Invalid public key'),
  );
  await expect(importX25519PublicKey(new Uint8Array(33))).rejects.toThrow(
    new RangeError('Invalid public key'),
  );
});

test('each key pair is new', async () => {
  const a = await generateClipboardKeyPair();
  const b = await generateClipboardKeyPair();
  expect(a.publicKey).not.toEqual(b.publicKey);
});

test('a fresh nonce each time', async () => {
  const { up, rd, ctx } = await setup();
  const ck = generateContentKey();
  expect(
    await wrapContentKey(ck, up.privateKey, rd.publicKey, ctx),
  ).not.toEqual(await wrapContentKey(ck, up.privateKey, rd.publicKey, ctx));
});

test('the layout is version ‖ nonce ‖ AES-GCM under HKDF(shared secret, "", label ‖ clipboard ID ‖ uploader ‖ reader)', async () => {
  const alice = await importClipboardKeyPair(ALICE_PRIVATE, ALICE_PUBLIC);
  const bob = await importClipboardKeyPair(BOB_PRIVATE, BOB_PUBLIC);
  const ctx: WrapContext = {
    clipboardId: 'clip-1',
    uploaderPublicKey: ALICE_PUBLIC,
    readerPublicKey: BOB_PUBLIC,
  };
  const contentKey = new Uint8Array(32).fill(9);
  const nonce = new Uint8Array(12).fill(5);
  const wrapped = await wrapContentKeyWithNonce(
    contentKey,
    alice.privateKey,
    BOB_PUBLIC,
    ctx,
    nonce,
  );
  expect(wrapped).toHaveLength(61);
  expect(wrapped[0]).toBe(1);
  expect(wrapped.subarray(1, 13)).toEqual(nonce);

  // The same bytes from Node's own HKDF and AES-GCM, with the RFC 7748 shared secret.
  const wrapKey = hkdfSync(
    'sha256',
    SHARED,
    new Uint8Array(0),
    concatBytes(
      utf8('clipboard.now wrap v1'),
      utf8('clip-1'),
      ALICE_PUBLIC,
      BOB_PUBLIC,
    ),
    32,
  );
  const decipher = createDecipheriv(
    'aes-256-gcm',
    new Uint8Array(wrapKey),
    nonce,
  );
  decipher.setAuthTag(wrapped.subarray(wrapped.length - 16));
  const plaintext = Buffer.concat([
    decipher.update(wrapped.subarray(13, wrapped.length - 16)),
    decipher.final(),
  ]);
  expect(new Uint8Array(plaintext)).toEqual(contentKey);

  // Both sides reach the same wrap key.
  expect(
    await unwrapContentKey(wrapped, bob.privateKey, ALICE_PUBLIC, ctx),
  ).toEqual(contentKey);
});

test('a pair imported from fixed bytes wraps and unwraps with a generated pair', async () => {
  const alice = await importClipboardKeyPair(ALICE_PRIVATE, ALICE_PUBLIC);
  expect(alice.privateKey.extractable).toBe(false);
  expect(alice.publicKey).toEqual(ALICE_PUBLIC);
  const other = await generateClipboardKeyPair();

  const ck = generateContentKey();
  const aliceFirst: WrapContext = {
    clipboardId: 'clip-1',
    uploaderPublicKey: alice.publicKey,
    readerPublicKey: other.publicKey,
  };
  const wrapped = await wrapContentKey(
    ck,
    alice.privateKey,
    other.publicKey,
    aliceFirst,
  );
  expect(
    await unwrapContentKey(
      wrapped,
      other.privateKey,
      alice.publicKey,
      aliceFirst,
    ),
  ).toEqual(ck);

  const otherFirst: WrapContext = {
    clipboardId: 'clip-1',
    uploaderPublicKey: other.publicKey,
    readerPublicKey: alice.publicKey,
  };
  const back = await wrapContentKey(
    ck,
    other.privateKey,
    alice.publicKey,
    otherFirst,
  );
  expect(
    await unwrapContentKey(back, alice.privateKey, other.publicKey, otherFirst),
  ).toEqual(ck);
});

test('importClipboardKeyPair refuses keys that are not 32 bytes', async () => {
  await expect(
    importClipboardKeyPair(new Uint8Array(31), ALICE_PUBLIC),
  ).rejects.toThrow(RangeError);
  await expect(
    importClipboardKeyPair(ALICE_PRIVATE, new Uint8Array(33)),
  ).rejects.toThrow(RangeError);
});

test('wrapContentKey refuses a content key that is not 32 bytes, without the key in the message', async () => {
  const { up, rd, ctx } = await setup();
  for (const length of [0, 16, 31, 33]) {
    const failure = await failureOf(
      wrapContentKey(
        new Uint8Array(length).fill(0xab),
        up.privateKey,
        rd.publicKey,
        ctx,
      ),
    );
    expect(failure).toBeInstanceOf(RangeError);
    expect((failure as RangeError).message).toBe('Invalid content key length');
  }
});

test('wrapContentKey refuses a nonce that is not 12 bytes and public keys that are not 32', async () => {
  const { up, rd, ctx } = await setup();
  const ck = generateContentKey();
  await expect(
    wrapContentKeyWithNonce(
      ck,
      up.privateKey,
      rd.publicKey,
      ctx,
      new Uint8Array(11),
    ),
  ).rejects.toThrow(RangeError);
  await expect(
    wrapContentKey(ck, up.privateKey, rd.publicKey.slice(1), ctx),
  ).rejects.toThrow(RangeError);
  await expect(
    wrapContentKey(ck, up.privateKey, rd.publicKey, {
      ...ctx,
      uploaderPublicKey: up.publicKey.slice(1),
    }),
  ).rejects.toThrow(RangeError);
  await expect(
    wrapContentKey(ck, up.privateKey, rd.publicKey, {
      ...ctx,
      readerPublicKey: new Uint8Array(33),
    }),
  ).rejects.toThrow(RangeError);
});

test('wrapContentKey refuses a context that names another reader, and unwrapContentKey another uploader', async () => {
  const { up, rd, ctx } = await setup();
  const outsider = await generateClipboardKeyPair();
  const ck = generateContentKey();

  // The key goes to `rd`, but the context says the reader is someone else.
  for (const wrap of [
    () =>
      wrapContentKey(ck, up.privateKey, rd.publicKey, {
        ...ctx,
        readerPublicKey: outsider.publicKey,
      }),
    () =>
      wrapContentKeyWithNonce(
        ck,
        up.privateKey,
        rd.publicKey,
        { ...ctx, readerPublicKey: outsider.publicKey },
        new Uint8Array(12),
      ),
    // The uploader's own key named as the reader is no better.
    () =>
      wrapContentKey(ck, up.privateKey, rd.publicKey, {
        ...ctx,
        readerPublicKey: up.publicKey,
      }),
  ]) {
    const failure = await failureOf(wrap());
    expect(failure).toBeInstanceOf(RangeError);
    expect((failure as RangeError).message).toBe('Invalid wrap context');
  }

  // The same, the other way round: the key opens under `up`, but the context
  // names `outsider` as the uploader.
  const wrapped = await wrapContentKey(ck, up.privateKey, rd.publicKey, ctx);
  for (const uploaderPublicKey of [outsider.publicKey, rd.publicKey]) {
    const failure = await failureOf(
      unwrapContentKey(wrapped, rd.privateKey, up.publicKey, {
        ...ctx,
        uploaderPublicKey,
      }),
    );
    expect(failure).toBeInstanceOf(DecryptError);
    expect((failure as DecryptError).message).toBe("Couldn't decrypt");
  }
  // And the matching context still opens it.
  expect(
    await unwrapContentKey(wrapped, rd.privateKey, up.publicKey, ctx),
  ).toEqual(ck);
});

// The two X25519 public keys with no real shared secret: u = 0 and u = 1 are
// points of small order, so the Diffie-Hellman result is all zeros whatever the
// private key, and a key wrapped under it could be opened by anyone.
const LOW_ORDER_KEYS: [string, Uint8Array<ArrayBuffer>][] = [
  ['u = 0 (all zeros)', new Uint8Array(32)],
  ['u = 1', new Uint8Array(32).fill(0, 1).fill(1, 0, 1)],
];

afterEach(() => {
  vi.restoreAllMocks();
});

test.each(LOW_ORDER_KEYS)(
  'wrapContentKey refuses a reader whose public key is %s',
  async (_, lowOrder) => {
    const { up } = await setup();
    // The context names the low-order key as the reader, so it is the shared
    // secret, not the 32-byte check on the context, that has to refuse it.
    const ctx: WrapContext = {
      clipboardId: 'clip-1',
      uploaderPublicKey: up.publicKey,
      readerPublicKey: lowOrder,
    };
    const failure = await failureOf(
      wrapContentKey(generateContentKey(), up.privateKey, lowOrder, ctx),
    );
    expect(failure).toBeDefined();
    expect(failure).not.toBeInstanceOf(DecryptError);
  },
);

test.each(LOW_ORDER_KEYS)(
  'unwrapContentKey refuses an uploader whose public key is %s',
  async (_, lowOrder) => {
    const { up, rd, ctx } = await setup();
    const wrapped = await wrapContentKey(
      generateContentKey(),
      up.privateKey,
      rd.publicKey,
      ctx,
    );
    const failure = await failureOf(
      unwrapContentKey(wrapped, rd.privateKey, lowOrder, {
        ...ctx,
        uploaderPublicKey: lowOrder,
      }),
    );
    expect(failure).toBeInstanceOf(DecryptError);
  },
);

test('wrapContentKey refuses an all-zero shared secret even if the platform returns one', async () => {
  const { up, rd, ctx } = await setup();
  vi.spyOn(crypto.subtle, 'deriveBits').mockResolvedValue(new ArrayBuffer(32));
  // A fixed message, nothing about any key.
  const failure = await failureOf(
    wrapContentKey(generateContentKey(), up.privateKey, rd.publicKey, ctx),
  );
  expect(failure).toBeInstanceOf(RangeError);
  expect((failure as RangeError).message).toBe('Invalid public key');
});

test('unwrapContentKey does not open a key wrapped under an all-zero shared secret', async () => {
  const { up, rd, ctx } = await setup();
  vi.spyOn(crypto.subtle, 'deriveBits').mockResolvedValue(new ArrayBuffer(32));
  // Wrapped under HKDF(0^32, public info), which anyone can make.
  const wrapKey = hkdfSync(
    'sha256',
    new Uint8Array(32),
    new Uint8Array(0),
    concatBytes(
      utf8('clipboard.now wrap v1'),
      utf8(ctx.clipboardId),
      ctx.uploaderPublicKey,
      ctx.readerPublicKey,
    ),
    32,
  );
  const nonce = new Uint8Array(12).fill(1);
  const cipher = createCipheriv('aes-256-gcm', new Uint8Array(wrapKey), nonce);
  const forged = new Uint8Array(
    Buffer.concat([
      Buffer.from([1]),
      nonce,
      cipher.update(new Uint8Array(32).fill(7)),
      cipher.final(),
      cipher.getAuthTag(),
    ]),
  );
  expect(forged).toHaveLength(61);
  const unwrapFailure = await failureOf(
    unwrapContentKey(forged, rd.privateKey, up.publicKey, ctx),
  );
  expect(unwrapFailure).toBeInstanceOf(DecryptError);
  expect((unwrapFailure as DecryptError).message).toBe("Couldn't decrypt");
});

test('bad inputs all fail with the same DecryptError', async () => {
  const { up, rd, ctx } = await setup();
  const wrapped = await wrapContentKey(
    generateContentKey(),
    up.privateKey,
    rd.publicKey,
    ctx,
  );
  const flipped = (at: number) => {
    const copy = wrapped.slice();
    copy[at]! ^= 1;
    return copy;
  };
  const signing = await generateSigningKeyPair();
  const attempts: [string, () => Promise<unknown>][] = [
    [
      'empty',
      () =>
        unwrapContentKey(new Uint8Array(0), rd.privateKey, up.publicKey, ctx),
    ],
    [
      'version only',
      () =>
        unwrapContentKey(wrapped.slice(0, 1), rd.privateKey, up.publicKey, ctx),
    ],
    [
      'truncated',
      () =>
        unwrapContentKey(
          wrapped.slice(0, 60),
          rd.privateKey,
          up.publicKey,
          ctx,
        ),
    ],
    [
      'extended',
      () =>
        unwrapContentKey(
          new Uint8Array([...wrapped, 0]),
          rd.privateKey,
          up.publicKey,
          ctx,
        ),
    ],
    [
      'wrong version',
      () => unwrapContentKey(flipped(0), rd.privateKey, up.publicKey, ctx),
    ],
    [
      'flipped nonce',
      () => unwrapContentKey(flipped(5), rd.privateKey, up.publicKey, ctx),
    ],
    [
      'flipped ciphertext',
      () => unwrapContentKey(flipped(30), rd.privateKey, up.publicKey, ctx),
    ],
    [
      'flipped tag',
      () => unwrapContentKey(flipped(60), rd.privateKey, up.publicKey, ctx),
    ],
    [
      'public key too short',
      () =>
        unwrapContentKey(wrapped, rd.privateKey, up.publicKey.slice(1), ctx),
    ],
    [
      'public key of all zeros',
      () => unwrapContentKey(wrapped, rd.privateKey, new Uint8Array(32), ctx),
    ],
    [
      'context key too short',
      () =>
        unwrapContentKey(wrapped, rd.privateKey, up.publicKey, {
          ...ctx,
          readerPublicKey: rd.publicKey.slice(1),
        }),
    ],
    [
      'a key that cannot derive',
      () => unwrapContentKey(wrapped, signing.privateKey, up.publicKey, ctx),
    ],
  ];
  for (const [, attempt] of attempts) {
    const failure = await failureOf(attempt());
    expect(failure).toBeInstanceOf(DecryptError);
    expect((failure as DecryptError).message).toBe("Couldn't decrypt");
  }
});

test('the inputs are copied, so changing them during the awaits changes nothing', async () => {
  const { up, rd, ctx } = await setup();
  const ck = generateContentKey();
  const expected = ck.slice();
  const pending = wrapContentKey(ck, up.privateKey, rd.publicKey, ctx);
  ck.fill(0);
  const wrapped = await pending;
  expect(
    await unwrapContentKey(wrapped, rd.privateKey, up.publicKey, ctx),
  ).toEqual(expected);
});
