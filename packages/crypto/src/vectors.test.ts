import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { create, toBinary } from '@bufbuild/protobuf';
import { type Item_Kind, ItemHeaderSchema } from '@clipboard/proto-gen';
import { describe, expect, test } from 'vitest';
import { decryptBytes, encryptBytes, encryptedSize } from './blob.js';
import {
  deviceIdFromSecret,
  signMemberKey,
  signOwnerKey,
  verifyMemberKey,
  verifyOwnerKey,
} from './device.js';
import { decryptHeader, encryptHeaderWithNonce } from './header.js';
import {
  checkCode,
  codeFromDigest,
  commitmentMatches,
  keyCommitment,
} from './joining.js';
import { importClipboardKeyPair } from './keys.js';
import { unwrapContentKey, wrapContentKeyWithNonce } from './wrap.js';

// vectors/v1.json is written by scripts/make-vectors.ts, a second
// implementation that uses node:crypto alone. These tests check that this
// package produces and accepts exactly the same bytes.

interface Vectors {
  deviceId: { name: string; secretHex: string; id: string }[];
  header: {
    name: string;
    contentKeyHex: string;
    kind: number;
    nonceHex: string;
    header: { fileName?: string; mimeType: string; contentSize: string };
    headerBytesHex: string;
    sealedHex: string;
  }[];
  blob: {
    name: string;
    contentKeyHex: string;
    size: number;
    sealedSize: number;
    sealedHex?: string;
    sealedSha256?: string;
    sealedFirst64Hex?: string;
  }[];
  wrap: {
    name: string;
    clipboardId: string;
    uploaderPrivateKeyHex: string;
    uploaderPublicKeyHex: string;
    readerPrivateKeyHex: string;
    readerPublicKeyHex: string;
    contentKeyHex: string;
    nonceHex: string;
    wrappedHex: string;
  }[];
  commitment: {
    name: string;
    clipboardId: string;
    memberPublicKeyHex: string;
    commitmentHex: string;
  }[];
  checkCode: {
    name: string;
    clipboardId: string;
    ownerPublicKeyHex: string;
    memberPublicKeyHex: string;
    ownerNonceHex: string;
    signingKeys?: { ownerHex: string; memberHex: string };
    digestHex: string;
    code: string;
  }[];
  signatures: {
    name: string;
    seedHex: string;
    publicKeyHex: string;
    deviceId: string;
    owner: { clipboardPublicKeyHex: string; signatureHex: string };
    member: {
      clipboardId: string;
      clipboardPublicKeyHex: string;
      signatureHex: string;
    };
  }[];
}

const vectors = JSON.parse(
  readFileSync(new URL('../vectors/v1.json', import.meta.url), 'utf8'),
) as Vectors;

const fromHex = (s: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(Buffer.from(s, 'hex'));
const toHex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

/** Byte `i` is `i % 251`, the plaintext of every blob vector. */
function pattern(n: number): Uint8Array<ArrayBuffer> {
  return Uint8Array.from({ length: n }, (_, i) => i % 251);
}

test('every section has vectors, so nothing passes by being empty', () => {
  for (const [section, entries] of Object.entries(vectors)) {
    if (Array.isArray(entries)) {
      expect(entries.length, section).toBeGreaterThan(0);
    }
  }
  expect(vectors.blob.map((v) => v.size)).toEqual([
    0, 1, 65535, 65536, 65537, 200000,
  ]);
  expect(vectors.checkCode.map((v) => v.signingKeys !== undefined)).toEqual([
    false,
    true,
  ]);
});

describe('device ID', () => {
  test.each(vectors.deviceId)('$name', async (v) => {
    expect(await deviceIdFromSecret(fromHex(v.secretHex))).toBe(v.id);
  });
});

describe('header', () => {
  test.each(vectors.header)('$name', async (v) => {
    const header = create(ItemHeaderSchema, {
      fileName: v.header.fileName,
      mimeType: v.header.mimeType,
      contentSize: BigInt(v.header.contentSize),
    });
    const contentKey = fromHex(v.contentKeyHex);
    const kind = v.kind as Item_Kind;

    expect(toHex(toBinary(ItemHeaderSchema, header))).toBe(v.headerBytesHex);
    const sealed = await encryptHeaderWithNonce(
      contentKey,
      kind,
      header,
      fromHex(v.nonceHex),
    );
    expect(toHex(sealed)).toBe(v.sealedHex);
    // And the other implementation's bytes open to the same header.
    expect(await decryptHeader(contentKey, kind, fromHex(v.sealedHex))).toEqual(
      header,
    );
  });
});

describe('blob', () => {
  test.each(vectors.blob)('$name', async (v) => {
    const contentKey = fromHex(v.contentKeyHex);
    const sealed = await encryptBytes(contentKey, pattern(v.size));

    expect(sealed).toHaveLength(v.sealedSize);
    expect(encryptedSize(v.size)).toBe(v.sealedSize);
    if (v.sealedHex !== undefined) {
      expect(toHex(sealed)).toBe(v.sealedHex);
      expect(await decryptBytes(contentKey, fromHex(v.sealedHex))).toEqual(
        pattern(v.size),
      );
    } else {
      expect(createHash('sha256').update(sealed).digest('hex')).toBe(
        v.sealedSha256,
      );
      expect(toHex(sealed.subarray(0, 64))).toBe(v.sealedFirst64Hex);
    }
  });
});

describe('wrap', () => {
  test.each(vectors.wrap)('$name', async (v) => {
    const uploader = await importClipboardKeyPair(
      fromHex(v.uploaderPrivateKeyHex),
      fromHex(v.uploaderPublicKeyHex),
    );
    const reader = await importClipboardKeyPair(
      fromHex(v.readerPrivateKeyHex),
      fromHex(v.readerPublicKeyHex),
    );
    const ctx = {
      clipboardId: v.clipboardId,
      uploaderPublicKey: uploader.publicKey,
      readerPublicKey: reader.publicKey,
    };

    const wrapped = await wrapContentKeyWithNonce(
      fromHex(v.contentKeyHex),
      uploader.privateKey,
      reader.publicKey,
      ctx,
      fromHex(v.nonceHex),
    );
    expect(toHex(wrapped)).toBe(v.wrappedHex);
    // The reader opens the other implementation's bytes with its own key.
    const opened = await unwrapContentKey(
      fromHex(v.wrappedHex),
      reader.privateKey,
      uploader.publicKey,
      ctx,
    );
    expect(toHex(opened)).toBe(v.contentKeyHex);
  });
});

describe('commitment', () => {
  test.each(vectors.commitment)('$name', async (v) => {
    const memberPublicKey = fromHex(v.memberPublicKeyHex);
    expect(toHex(await keyCommitment(v.clipboardId, memberPublicKey))).toBe(
      v.commitmentHex,
    );
    expect(
      await commitmentMatches(
        fromHex(v.commitmentHex),
        v.clipboardId,
        memberPublicKey,
      ),
    ).toBe(true);
  });
});

describe('check code', () => {
  test.each(vectors.checkCode)('$name', async (v) => {
    const code = await checkCode({
      clipboardId: v.clipboardId,
      ownerPublicKey: fromHex(v.ownerPublicKeyHex),
      memberPublicKey: fromHex(v.memberPublicKeyHex),
      ownerNonce: fromHex(v.ownerNonceHex),
      signingKeys: v.signingKeys && {
        owner: fromHex(v.signingKeys.ownerHex),
        member: fromHex(v.signingKeys.memberHex),
      },
    });
    expect(code).toBe(v.code);
    // The code is the first 20 bits of the digest, whatever made the digest.
    expect(codeFromDigest(fromHex(v.digestHex))).toBe(v.code);
  });
});

describe('signatures', () => {
  test.each(vectors.signatures)('$name', async (v) => {
    // The package only makes random non-extractable signing keys, so the key
    // comes from the seed through a JWK.
    const privateKey = await crypto.subtle.importKey(
      'jwk',
      {
        kty: 'OKP',
        crv: 'Ed25519',
        d: Buffer.from(v.seedHex, 'hex').toString('base64url'),
        x: Buffer.from(v.publicKeyHex, 'hex').toString('base64url'),
      },
      { name: 'Ed25519' },
      false,
      ['sign'],
    );
    const publicKey = fromHex(v.publicKeyHex);
    const ownerKey = fromHex(v.owner.clipboardPublicKeyHex);
    const ownerSignature = fromHex(v.owner.signatureHex);
    const memberKey = fromHex(v.member.clipboardPublicKeyHex);
    const memberSignature = fromHex(v.member.signatureHex);

    // Ed25519 is deterministic: the same bytes signed give the same signature.
    expect(toHex(await signOwnerKey(privateKey, v.deviceId, ownerKey))).toBe(
      v.owner.signatureHex,
    );
    expect(
      toHex(
        await signMemberKey(
          privateKey,
          v.member.clipboardId,
          v.deviceId,
          memberKey,
        ),
      ),
    ).toBe(v.member.signatureHex);

    expect(
      await verifyOwnerKey(publicKey, ownerSignature, v.deviceId, ownerKey),
    ).toBe(true);
    expect(
      await verifyMemberKey(
        publicKey,
        memberSignature,
        v.member.clipboardId,
        v.deviceId,
        memberKey,
      ),
    ).toBe(true);

    // The vectors aren't accepted for anything else: another device ID, and
    // one kind of signature taken for the other.
    expect(
      await verifyOwnerKey(publicKey, ownerSignature, 'x'.repeat(26), ownerKey),
    ).toBe(false);
    expect(
      await verifyMemberKey(
        publicKey,
        ownerSignature,
        v.member.clipboardId,
        v.deviceId,
        ownerKey,
      ),
    ).toBe(false);
  });
});
