import { createCipheriv, hkdfSync } from 'node:crypto';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  CHUNK_SIZE,
  createDecryptStream,
  createEncryptStream,
  decryptBytes,
  encryptBytes,
  encryptedSize,
} from './blob';
import { concatBytes } from './bytes';
import { generateContentKey } from './content';
import { DecryptError } from './errors';

const SEALED_CHUNK = CHUNK_SIZE + 16;

afterEach(() => {
  vi.restoreAllMocks();
});

/** Byte `i` is `i % 251`, so a shifted or swapped chunk never looks the same. */
function pattern(n: number): Uint8Array<ArrayBuffer> {
  return Uint8Array.from({ length: n }, (_, i) => i % 251);
}

/** Cuts `bytes` into pieces of the given sizes, which must sum to its length. */
function splitInto(bytes: Uint8Array, sizes: number[]): Uint8Array[] {
  expect(sizes.reduce((a, b) => a + b, 0)).toBe(bytes.length);
  const pieces: Uint8Array[] = [];
  let offset = 0;
  for (const size of sizes) {
    pieces.push(bytes.slice(offset, offset + size));
    offset += size;
  }
  return pieces;
}

/** Feeds the pieces to the stream and returns everything that comes out. */
async function pipe(
  stream: TransformStream<Uint8Array, Uint8Array>,
  pieces: Uint8Array[],
): Promise<Uint8Array<ArrayBuffer>> {
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const writing = (async () => {
    for (const piece of pieces) {
      await writer.write(piece);
    }
    await writer.close();
  })();
  const collected: Uint8Array[] = [];
  const reading = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        return;
      }
      collected.push(value);
    }
  })();
  await Promise.all([writing, reading]);
  return concatBytes(...collected);
}

/** What a consumer sees: the plaintext it got, then how the stream ended. */
async function pipeUntilEnd(
  stream: TransformStream<Uint8Array, Uint8Array>,
  pieces: Uint8Array[],
): Promise<{ received: Uint8Array; error: unknown }> {
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const writing = (async () => {
    for (const piece of pieces) {
      await writer.write(piece);
    }
    await writer.close();
  })().catch(() => undefined);
  const collected: Uint8Array[] = [];
  let error: unknown;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      collected.push(value);
    }
  } catch (e) {
    error = e;
  }
  await writing;
  return { received: concatBytes(...collected), error };
}

describe('encryptedSize', () => {
  test.each([
    [0, 17],
    [1, 18],
    [65535, 65552],
    [65536, 65553],
    [65537, 65570],
    [200000, 200065],
  ])('encryptedSize(%i) = %i', (n, size) => {
    expect(encryptedSize(n)).toBe(size);
  });

  test.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects %s',
    (n) => {
      expect(() => encryptedSize(n)).toThrow(RangeError);
    },
  );
});

describe('round trip', () => {
  test.each([0, 1, 65535, 65536, 65537, 3 * 65536, 200000])(
    'round-trips %i bytes and matches encryptedSize',
    async (n) => {
      const key = generateContentKey();
      const sealed = await encryptBytes(key, pattern(n));
      expect(sealed.length).toBe(encryptedSize(n));
      expect(await decryptBytes(key, sealed)).toEqual(pattern(n));
    },
  );

  test('the output starts with version 1', async () => {
    const sealed = await encryptBytes(generateContentKey(), pattern(10));
    expect(sealed[0]).toBe(1);
  });

  test('an exact multiple of the chunk size gets no empty chunk', async () => {
    const sealed = await encryptBytes(generateContentKey(), pattern(2 * 65536));
    expect(sealed.length).toBe(1 + 2 * SEALED_CHUNK);
  });

  test('a view into a larger buffer is encrypted as just that view', async () => {
    const key = generateContentKey();
    const big = pattern(1000);
    const view = big.subarray(100, 300);
    const sealed = await encryptBytes(key, view);
    expect(await decryptBytes(key, sealed)).toEqual(
      pattern(1000).slice(100, 300),
    );
    expect(await decryptBytes(key, sealed.subarray(0))).toEqual(view);
  });

  test('the bytes functions copy their input, so changing it later changes nothing', async () => {
    const key = generateContentKey();
    const plain = pattern(3 * CHUNK_SIZE);
    const sealing = encryptBytes(key, plain);
    plain.fill(0);
    const sealed = await sealing;
    const opening = decryptBytes(key, sealed);
    sealed.fill(0);
    expect(await opening).toEqual(pattern(3 * CHUNK_SIZE));
  });
});

describe('streams', () => {
  test('input piece sizes do not change the ciphertext', async () => {
    const key = generateContentKey();
    const whole = await pipe(createEncryptStream(key), [pattern(140000)]);
    const pieces = await pipe(
      createEncryptStream(key),
      splitInto(pattern(140000), [1, 65535, 3, 70000, 4461]),
    );
    expect(pieces).toEqual(whole);
  });

  test('empty pieces do not change the ciphertext', async () => {
    const key = generateContentKey();
    const whole = await pipe(createEncryptStream(key), [pattern(70000)]);
    const pieces = await pipe(
      createEncryptStream(key),
      splitInto(pattern(70000), [0, 65536, 0, 0, 4464, 0]),
    );
    expect(pieces).toEqual(whole);
  });

  test('one byte at a time gives the same ciphertext as one piece', async () => {
    const key = generateContentKey();
    const n = 65540;
    const whole = await pipe(createEncryptStream(key), [pattern(n)]);
    const bytes = await pipe(
      createEncryptStream(key),
      splitInto(pattern(n), new Array<number>(n).fill(1)),
    );
    expect(bytes).toEqual(whole);
    expect(await decryptBytes(key, bytes)).toEqual(pattern(n));
  });

  test('a stream and encryptBytes make the same bytes', async () => {
    const key = generateContentKey();
    for (const n of [0, 1, 65536, 65537, 200000]) {
      const streamed = await pipe(createEncryptStream(key), [pattern(n)]);
      expect(streamed).toEqual(await encryptBytes(key, pattern(n)));
    }
  });

  test('an empty stream is one empty final chunk', async () => {
    const key = generateContentKey();
    const sealed = await pipe(createEncryptStream(key), []);
    expect(sealed.length).toBe(17);
    expect(await decryptBytes(key, sealed)).toEqual(new Uint8Array(0));
  });

  test('the encrypt stream holds back a full chunk until it knows whether it is the last', async () => {
    const key = generateContentKey();
    const stream = createEncryptStream(key);
    const writer = stream.writable.getWriter();
    const reader = stream.readable.getReader();
    const firstRead = reader.read();
    await writer.write(pattern(CHUNK_SIZE));
    // A full chunk is not sealed yet: the next byte might never come.
    const early = await Promise.race([
      firstRead,
      new Promise<'nothing'>((resolve) =>
        setTimeout(() => resolve('nothing'), 50),
      ),
    ]);
    expect(early).toBe('nothing');
    const closing = writer.close();
    const first = await firstRead;
    expect(first.value?.length).toBe(1 + SEALED_CHUNK);
    expect((await reader.read()).done).toBe(true);
    await closing;
  });

  test('the body key is derived once per stream, not once per chunk', async () => {
    const key = generateContentKey();
    const derive = vi.spyOn(crypto.subtle, 'deriveKey');
    const sealed = await pipe(createEncryptStream(key), [
      pattern(3 * CHUNK_SIZE + 1),
    ]);
    expect(derive).toHaveBeenCalledTimes(1);
    derive.mockClear();
    await pipe(createDecryptStream(key), [sealed]);
    expect(derive).toHaveBeenCalledTimes(1);
    derive.mockClear();
    await decryptBytes(
      key,
      await encryptBytes(key, pattern(3 * CHUNK_SIZE + 1)),
    );
    expect(derive).toHaveBeenCalledTimes(2);
  });

  test('decrypting in odd pieces gives the plaintext', async () => {
    const key = generateContentKey();
    const n = 3 * 65536 + 5;
    const sealed = await encryptBytes(key, pattern(n));
    const splits: number[][] = [
      [sealed.length],
      [1, sealed.length - 1],
      [1, 16, SEALED_CHUNK - 16, sealed.length - 1 - SEALED_CHUNK],
      [
        1 + SEALED_CHUNK - 1,
        2,
        2 * SEALED_CHUNK - 1,
        sealed.length - 1 - 3 * SEALED_CHUNK,
      ],
      [0, 1, 0, 70000, sealed.length - 70001],
    ];
    for (const sizes of splits) {
      const opened = await pipe(
        createDecryptStream(key),
        splitInto(sealed, sizes),
      );
      expect(opened).toEqual(pattern(n));
    }
  });

  test('decrypting one byte at a time gives the plaintext', async () => {
    const key = generateContentKey();
    const n = 65540;
    const sealed = await encryptBytes(key, pattern(n));
    const opened = await pipe(
      createDecryptStream(key),
      splitInto(sealed, new Array<number>(sealed.length).fill(1)),
    );
    expect(opened).toEqual(pattern(n));
  });
});

describe('tampering', () => {
  test.each([
    [
      'flipped byte',
      (b: Uint8Array) => {
        b[100]! ^= 1;
        return b;
      },
    ],
    ['cut after a chunk', (b: Uint8Array) => b.subarray(0, 1 + 65552)],
    ['dropped last chunk', (b: Uint8Array) => b.subarray(0, 1 + 3 * 65552)],
    [
      'swapped chunks',
      (b: Uint8Array) =>
        concatBytes(
          b.subarray(0, 1),
          b.subarray(1 + 65552, 1 + 2 * 65552),
          b.subarray(1, 1 + 65552),
          b.subarray(1 + 2 * 65552),
        ),
    ],
    [
      'appended chunk',
      (b: Uint8Array) => concatBytes(b, b.subarray(1, 1 + 65552)),
    ],
    [
      'wrong version',
      (b: Uint8Array) => {
        b[0] = 2;
        return b;
      },
    ],
    [
      'version 0',
      (b: Uint8Array) => {
        b[0] = 0;
        return b;
      },
    ],
    ['no version byte', (b: Uint8Array) => b.subarray(1)],
    [
      'flipped tag byte',
      (b: Uint8Array) => {
        b[b.length - 1]! ^= 1;
        return b;
      },
    ],
    [
      'flipped byte in the last chunk',
      (b: Uint8Array) => {
        b[1 + 3 * 65552 + 2]! ^= 1;
        return b;
      },
    ],
    ['empty', () => new Uint8Array(0)],
    ['version only', (b: Uint8Array) => b.subarray(0, 1)],
    [
      'final piece shorter than a tag',
      (b: Uint8Array) => b.subarray(0, 1 + 3 * 65552 + 15),
    ],
    [
      'one byte extra at the end',
      (b: Uint8Array) => concatBytes(b, new Uint8Array(1)),
    ],
  ])('%s fails', async (_, tamper) => {
    const key = generateContentKey();
    const sealed = await encryptBytes(key, pattern(3 * 65536 + 5));
    const bad = tamper(sealed);
    await expect(decryptBytes(key, bad)).rejects.toThrow("Couldn't decrypt");
    await expect(decryptBytes(key, bad)).rejects.toThrow(DecryptError);
  });

  test('wrong key fails', async () => {
    const sealed = await encryptBytes(generateContentKey(), pattern(10));
    await expect(decryptBytes(generateContentKey(), sealed)).rejects.toThrow(
      DecryptError,
    );
  });

  test('a short body cut to nothing after the version fails', async () => {
    const key = generateContentKey();
    const sealed = await encryptBytes(key, new Uint8Array(0));
    expect(sealed.length).toBe(17);
    await expect(
      decryptBytes(key, sealed.subarray(0, 16)),
    ).rejects.toBeInstanceOf(DecryptError);
  });

  test('a stream that fails errors with DecryptError', async () => {
    const key = generateContentKey();
    const sealed = await encryptBytes(key, pattern(3 * 65536 + 5));
    for (const bad of [
      sealed.subarray(0, 1 + 65552),
      sealed.subarray(1),
      sealed.subarray(0, 1),
      new Uint8Array(0),
    ]) {
      await expect(
        pipe(createDecryptStream(key), [bad]),
      ).rejects.toBeInstanceOf(DecryptError);
    }
    await expect(
      pipe(createDecryptStream(generateContentKey()), [sealed]),
    ).rejects.toBeInstanceOf(DecryptError);
  });

  test('a failing first chunk emits no plaintext at all', async () => {
    const key = generateContentKey();
    const sealed = await encryptBytes(key, pattern(3 * 65536 + 5));
    sealed[100]! ^= 1;
    const { received, error } = await pipeUntilEnd(
      createDecryptStream(key),
      splitInto(sealed, [1, 70000, sealed.length - 70001]),
    );
    expect(error).toBeInstanceOf(DecryptError);
    expect(received.length).toBe(0);
  });

  test('a failing later chunk emits nothing from that chunk', async () => {
    const key = generateContentKey();
    const sealed = await encryptBytes(key, pattern(3 * 65536 + 5));
    sealed[1 + SEALED_CHUNK + 10]! ^= 1; // in chunk 1
    const { received, error } = await pipeUntilEnd(createDecryptStream(key), [
      sealed,
    ]);
    expect(error).toBeInstanceOf(DecryptError);
    // At most chunk 0, which was authenticated on its own, and never more.
    expect(received.length).toBeLessThanOrEqual(CHUNK_SIZE);
    expect(received).toEqual(pattern(CHUNK_SIZE).subarray(0, received.length));
  });

  test('a truncated stream only fails once the input ends', async () => {
    const key = generateContentKey();
    const sealed = await encryptBytes(key, pattern(3 * 65536 + 5));
    const { received, error } = await pipeUntilEnd(createDecryptStream(key), [
      sealed.subarray(0, 1 + 3 * SEALED_CHUNK),
    ]);
    expect(error).toBeInstanceOf(DecryptError);
    // Chunks 0 to 2 were each authentic, but the last of them was opened as
    // final and failed, so it was never released.
    expect(received.length).toBeLessThanOrEqual(2 * CHUNK_SIZE);
    expect(received).toEqual(
      pattern(2 * CHUNK_SIZE).subarray(0, received.length),
    );
  });
});

test('the layout is version ‖ chunks of AES-GCM under HKDF(contentKey, "", label), counter ‖ last as the IV', async () => {
  const contentKey = new Uint8Array(32).fill(7);
  const plain = pattern(2 * 65536 + 10);
  const sealed = await encryptBytes(contentKey, plain);

  // The same bytes from Node's own HKDF and AES-GCM.
  const bodyKey = new Uint8Array(
    hkdfSync(
      'sha256',
      contentKey,
      new Uint8Array(0),
      'clipboard.now body v1',
      32,
    ),
  );
  const expected: Uint8Array[] = [new Uint8Array([1])];
  for (let i = 0; i < 3; i++) {
    const iv = new Uint8Array(12);
    iv[10] = i; // the counter is 11 bytes, big endian
    iv[11] = i === 2 ? 1 : 0;
    const cipher = createCipheriv('aes-256-gcm', bodyKey, iv);
    const chunk = plain.subarray(i * 65536, (i + 1) * 65536);
    expected.push(cipher.update(chunk), cipher.final(), cipher.getAuthTag());
  }
  expect(sealed).toEqual(
    concatBytes(...expected.map((p) => new Uint8Array(p))),
  );
});

test('the same key and plaintext give the same ciphertext (nonces are positions)', async () => {
  const key = generateContentKey();
  expect(await encryptBytes(key, pattern(100))).toEqual(
    await encryptBytes(key, pattern(100)),
  );
});

test('equal plaintext chunks of one body seal to different ciphertext', async () => {
  // Every chunk has its own IV, so equal plaintext never gives equal ciphertext.
  const key = generateContentKey();
  const sealed = await encryptBytes(key, new Uint8Array(3 * CHUNK_SIZE));
  const chunk0 = sealed.subarray(1, 1 + SEALED_CHUNK);
  const chunk1 = sealed.subarray(1 + SEALED_CHUNK, 1 + 2 * SEALED_CHUNK);
  expect(chunk0).not.toEqual(chunk1);
});
