import { createCipheriv, createDecipheriv, hkdfSync } from 'node:crypto';
import { create, toBinary } from '@bufbuild/protobuf';
import { Item_Kind, ItemHeaderSchema } from '@clipboard/proto-gen';
import { expect, test } from 'vitest';
import { generateContentKey } from './content.js';
import { DecryptError } from './errors.js';
import {
  decryptHeader,
  encryptHeader,
  encryptHeaderWithNonce,
} from './header.js';

const header = create(ItemHeaderSchema, {
  fileName: 'report.pdf',
  mimeType: 'application/pdf',
  contentSize: 1234n,
});

test('header round-trips and is version 1', async () => {
  const key = generateContentKey();
  const sealed = await encryptHeader(key, Item_Kind.FILE, header);
  expect(sealed[0]).toBe(1);
  expect(await decryptHeader(key, Item_Kind.FILE, sealed)).toEqual(header);
});

test('the kind is authenticated', async () => {
  const key = generateContentKey();
  const sealed = await encryptHeader(key, Item_Kind.TEXT, header);
  await expect(decryptHeader(key, Item_Kind.SECRET, sealed)).rejects.toThrow(
    new DecryptError(),
  );
});

test.each([
  [
    'flipped byte',
    (b: Uint8Array) => {
      b[20]! ^= 1;
    },
  ],
  [
    'wrong version',
    (b: Uint8Array) => {
      b[0] = 2;
    },
  ],
])('%s fails with the same message', async (_, tamper) => {
  const key = generateContentKey();
  const sealed = await encryptHeader(key, Item_Kind.FILE, header);
  tamper(sealed);
  await expect(decryptHeader(key, Item_Kind.FILE, sealed)).rejects.toThrow(
    "Couldn't decrypt",
  );
});

test('a fresh nonce each time', async () => {
  const key = generateContentKey();
  expect(await encryptHeader(key, Item_Kind.FILE, header)).not.toEqual(
    await encryptHeader(key, Item_Kind.FILE, header),
  );
});

test('every optional field survives, and absent stays absent', async () => {
  const key = generateContentKey();
  const full = create(ItemHeaderSchema, {
    fileName: 'photo.jpg',
    mimeType: 'image/jpeg',
    contentSize: 2n ** 40n,
    textPreview: '',
    textLength: 0,
    imagePreview: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
  });
  const opened = await decryptHeader(
    key,
    Item_Kind.IMAGE,
    await encryptHeader(key, Item_Kind.IMAGE, full),
  );
  expect(opened).toEqual(full);
  expect(opened.textPreview).toBe('');
  expect(opened.textLength).toBe(0);

  const bare = create(ItemHeaderSchema, { mimeType: 'text/plain' });
  const reopened = await decryptHeader(
    key,
    Item_Kind.TEXT,
    await encryptHeader(key, Item_Kind.TEXT, bare),
  );
  expect(reopened.fileName).toBeUndefined();
  expect(reopened.textPreview).toBeUndefined();
});

test('the layout is version ‖ nonce ‖ AES-GCM under HKDF(contentKey, "", label), kind as AAD', async () => {
  const contentKey = new Uint8Array(32).fill(9);
  const nonce = new Uint8Array(12).fill(5);
  const sealed = await encryptHeaderWithNonce(
    contentKey,
    Item_Kind.FILE,
    header,
    nonce,
  );
  expect(sealed[0]).toBe(1);
  expect(sealed.subarray(1, 13)).toEqual(nonce);

  // The same bytes from Node's own HKDF and AES-GCM.
  const headerKey = hkdfSync(
    'sha256',
    contentKey,
    new Uint8Array(0),
    'clipboard.now header v1',
    32,
  );
  const decipher = createDecipheriv(
    'aes-256-gcm',
    new Uint8Array(headerKey),
    nonce,
  );
  decipher.setAAD(new Uint8Array([Item_Kind.FILE]));
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  const plaintext = Buffer.concat([
    decipher.update(sealed.subarray(13, sealed.length - 16)),
    decipher.final(),
  ]);
  expect(new Uint8Array(plaintext)).toEqual(toBinary(ItemHeaderSchema, header));
});

test('bad inputs all fail with the same DecryptError', async () => {
  const key = generateContentKey();
  const sealed = await encryptHeader(key, Item_Kind.FILE, header);
  const inputs: [string, Uint8Array, Uint8Array][] = [
    ['empty', key, new Uint8Array(0)],
    ['version only', key, new Uint8Array([1])],
    ['shorter than a tag', key, sealed.slice(0, 28)],
    ['truncated', key, sealed.slice(0, sealed.length - 1)],
    ['extended', key, new Uint8Array([...sealed, 0])],
    ['wrong key', generateContentKey(), sealed],
  ];
  for (const [, contentKey, input] of inputs) {
    const failure = await decryptHeader(contentKey, Item_Kind.FILE, input).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(failure).toBeInstanceOf(DecryptError);
    expect((failure as DecryptError).message).toBe("Couldn't decrypt");
  }
});

test('a header that authenticates but is not a message fails with DecryptError', async () => {
  const contentKey = new Uint8Array(32).fill(3);
  const nonce = new Uint8Array(12).fill(4);
  const headerKey = hkdfSync(
    'sha256',
    contentKey,
    new Uint8Array(0),
    'clipboard.now header v1',
    32,
  );
  const cipher = createCipheriv(
    'aes-256-gcm',
    new Uint8Array(headerKey),
    nonce,
  );
  cipher.setAAD(new Uint8Array([Item_Kind.FILE]));
  // Field 1 with wire type 7, which doesn't exist.
  const body = Buffer.concat([
    cipher.update(new Uint8Array([0x0f])),
    cipher.final(),
  ]);
  const sealed = new Uint8Array(
    Buffer.concat([Buffer.from([1]), nonce, body, cipher.getAuthTag()]),
  );
  await expect(
    decryptHeader(contentKey, Item_Kind.FILE, sealed),
  ).rejects.toThrow(new DecryptError());
});

test('an unusable nonce or kind is refused', async () => {
  const key = generateContentKey();
  await expect(
    encryptHeaderWithNonce(key, Item_Kind.FILE, header, new Uint8Array(11)),
  ).rejects.toThrow(RangeError);
  await expect(encryptHeader(key, 256 as Item_Kind, header)).rejects.toThrow(
    RangeError,
  );
});

test.each([
  ['UNKNOWN (0)', Item_Kind.UNKNOWN],
  ['a number that is not a kind', 5 as Item_Kind],
  ['a negative number', -1 as Item_Kind],
  ['a fraction', 1.5 as Item_Kind],
])('nothing is sealed under kind %s', async (_, kind) => {
  const key = generateContentKey();
  const nonce = new Uint8Array(12);
  for (const attempt of [
    encryptHeader(key, kind, header),
    encryptHeaderWithNonce(key, kind, header, nonce),
  ]) {
    const failure = await attempt.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(failure).toBeInstanceOf(RangeError);
    expect((failure as RangeError).message).toBe('Invalid item kind');
  }
});

test('every item kind can still be sealed and opened', async () => {
  const key = generateContentKey();
  for (const kind of [
    Item_Kind.FILE,
    Item_Kind.TEXT,
    Item_Kind.IMAGE,
    Item_Kind.SECRET,
  ]) {
    expect(
      await decryptHeader(key, kind, await encryptHeader(key, kind, header)),
    ).toEqual(header);
  }
});

test('the header and nonce are copied before the first await', async () => {
  const key = generateContentKey();
  const original = create(ItemHeaderSchema, {
    fileName: 'report.pdf',
    mimeType: 'application/pdf',
    contentSize: 1234n,
    imagePreview: new Uint8Array([1, 2, 3]),
  });
  const changing = create(ItemHeaderSchema, {
    fileName: 'report.pdf',
    mimeType: 'application/pdf',
    contentSize: 1234n,
    imagePreview: new Uint8Array([1, 2, 3]),
  });

  const pending = encryptHeader(key, Item_Kind.FILE, changing);
  // Right after the call, before anything is awaited.
  changing.fileName = 'changed.txt';
  changing.mimeType = 'text/plain';
  changing.contentSize = 1n;
  changing.imagePreview!.fill(9);
  const sealed = await pending;
  expect(await decryptHeader(key, Item_Kind.FILE, sealed)).toEqual(original);

  const nonce = new Uint8Array(12).fill(5);
  const pendingWithNonce = encryptHeaderWithNonce(
    key,
    Item_Kind.FILE,
    original,
    nonce,
  );
  nonce.fill(0);
  const sealedWithNonce = await pendingWithNonce;
  expect(sealedWithNonce.subarray(1, 13)).toEqual(new Uint8Array(12).fill(5));
});
