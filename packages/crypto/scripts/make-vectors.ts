// Writes vectors/v1.json, the test vectors for the clipboard.now crypto protocol.
//
// An independent implementation of the wire format in
// docs/transfer-protocol.md ("Wire format and test vectors"). It imports
// nothing from the package: it uses only node:crypto and node:fs, so a vector
// the package fails points at a real difference between the two. Every input
// is fixed, so running it twice gives the same file:
//
//   yarn workspace @clipboard/crypto vectors
//
// Run it only to add vectors, or for a protocol change that bumps a label's
// version. Never edit vectors/v1.json by hand. A format change that bumps a
// label's version writes a new vectors/v2.json and keeps v1.json until old
// clients expire; this script, as written, produces v1 only.

import {
  type KeyObject,
  createCipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  hkdfSync,
  sign,
} from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';

const OUTPUT = new URL('../vectors/v1.json', import.meta.url);

const LABELS = {
  header: 'clipboard.now header v1',
  body: 'clipboard.now body v1',
  wrap: 'clipboard.now wrap v1',
  confirm: 'clipboard.now confirm v1',
  commit: 'clipboard.now commit v1',
  device: 'clipboard.now device v1',
  ownerKey: 'clipboard.now owner key v1',
  memberKey: 'clipboard.now member key v1',
};
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const BASE32_LOWER = 'abcdefghijklmnopqrstuvwxyz234567';
const CHUNK_SIZE = 65536;
const VERSION = 1;

// Item.Kind values: the single byte that authenticates a header.
const KIND = { FILE: 1, TEXT: 2, IMAGE: 3, SECRET: 4 };

// ---------------------------------------------------------------------------
// Byte helpers

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');
const base64url = (bytes: Uint8Array): string =>
  Buffer.from(bytes).toString('base64url');
const text = (s: string): Buffer => Buffer.from(s, 'utf8');
const concat = (...parts: Uint8Array[]): Buffer => Buffer.concat(parts);
const sha256 = (...parts: Uint8Array[]): Buffer =>
  createHash('sha256')
    .update(concat(...parts))
    .digest();

/**
 * A fixed input: SHA-256("vector " + label), cut to `size` bytes. The label is
 * internal to this script and is not necessarily the `name` of the entry that
 * uses it.
 */
function seed(label: string, size = 32): Buffer {
  return sha256(text(`vector ${label}`)).subarray(0, size);
}

/** Byte `i` is `i % 251`, so a shifted or swapped chunk never looks the same. */
function pattern(size: number): Buffer {
  return Buffer.from(Uint8Array.from({ length: size }, (_, i) => i % 251));
}

/** RFC 4648 base32, lowercase, no padding: the 128 bits plus two zero bits. */
function base32Lower128(bytes: Uint8Array): string {
  let bits = BigInt(`0x${hex(bytes)}`) << 2n;
  let out = '';
  for (let i = 0; i < 26; i++) {
    out = BASE32_LOWER.charAt(Number(bits & 31n)) + out;
    bits >>= 5n;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Primitives

/** HKDF-SHA256 with an empty salt, 32 bytes out. */
function hkdf(secret: Uint8Array, info: Uint8Array): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), info, 32));
}

/** AES-256-GCM with a 16-byte tag: returns ciphertext ‖ tag. */
function gcmSeal(
  key: Uint8Array,
  iv: Uint8Array,
  plaintext: Uint8Array,
  additionalData?: Uint8Array,
): Buffer {
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  if (additionalData) {
    cipher.setAAD(additionalData);
  }
  const ciphertext = concat(cipher.update(plaintext), cipher.final());
  return concat(ciphertext, cipher.getAuthTag());
}

// PKCS#8 wrappers around a raw 32-byte private key: SEQUENCE { version 0,
// AlgorithmIdentifier { OID 1.3.101.110 (X25519) or .112 (Ed25519) },
// OCTET STRING { OCTET STRING key } }. Only used to learn the public key,
// which a JWK private key needs next to `d`.
const PKCS8_PREFIX = {
  X25519: Buffer.from('302e020100300506032b656e04220420', 'hex'),
  Ed25519: Buffer.from('302e020100300506032b657004220420', 'hex'),
};

interface KeyPair {
  privateRaw: Buffer;
  publicRaw: Buffer;
  privateKey: KeyObject;
  publicKey: KeyObject;
}

/** The key pair whose private key is `privateRaw`, built through a JWK. */
function keyPairFromPrivate(
  curve: 'X25519' | 'Ed25519',
  privateRaw: Buffer,
): KeyPair {
  const fromDer = createPrivateKey({
    key: concat(PKCS8_PREFIX[curve], privateRaw),
    format: 'der',
    type: 'pkcs8',
  });
  const x = createPublicKey(fromDer).export({ format: 'jwk' }).x;
  if (x === undefined) {
    throw new Error('No public key');
  }
  const privateKey = createPrivateKey({
    key: { kty: 'OKP', crv: curve, d: base64url(privateRaw), x },
    format: 'jwk',
  });
  return {
    privateRaw,
    publicRaw: Buffer.from(x, 'base64url'),
    privateKey,
    publicKey: createPublicKey(privateKey),
  };
}

const keyPair = (curve: 'X25519' | 'Ed25519', name: string): KeyPair =>
  keyPairFromPrivate(curve, seed(name));

/** Fails loudly if this generator disagrees with the published test vectors. */
function selfCheck(): void {
  const expectHex = (what: string, actual: Uint8Array, expected: string) => {
    if (hex(actual) !== expected) {
      throw new Error(`Self-check failed: ${what}`);
    }
  };
  // RFC 8032 section 7.1, test 1: Ed25519 over the empty message.
  const ed = keyPairFromPrivate(
    'Ed25519',
    Buffer.from(
      '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
      'hex',
    ),
  );
  expectHex(
    'Ed25519 public key',
    ed.publicRaw,
    'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
  );
  expectHex(
    'Ed25519 signature',
    sign(null, Buffer.alloc(0), ed.privateKey),
    'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
  );
  // RFC 7748 section 6.1: Alice's and Bob's X25519 keys and their shared secret.
  const alice = keyPairFromPrivate(
    'X25519',
    Buffer.from(
      '77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a',
      'hex',
    ),
  );
  const bob = keyPairFromPrivate(
    'X25519',
    Buffer.from(
      '5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb',
      'hex',
    ),
  );
  expectHex(
    'X25519 public key',
    alice.publicRaw,
    '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a',
  );
  expectHex(
    'X25519 shared secret',
    diffieHellman({ privateKey: alice.privateKey, publicKey: bob.publicKey }),
    '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742',
  );
}

// ---------------------------------------------------------------------------
// The protocol

/** First 16 bytes of SHA-256("clipboard.now device v1" ‖ secret), in base32. */
function deviceId(secret: Uint8Array): string {
  return base32Lower128(sha256(text(LABELS.device), secret).subarray(0, 16));
}

function varint(value: bigint): Buffer {
  const bytes: number[] = [];
  do {
    const low = Number(value & 0x7fn);
    value >>= 7n;
    bytes.push(value > 0n ? low | 0x80 : low);
  } while (value > 0n);
  return Buffer.from(bytes);
}

const WIRE_VARINT = 0;
const WIRE_LENGTH_DELIMITED = 2;
const tag = (field: number, wireType: number): Buffer =>
  varint(BigInt((field << 3) | wireType));
const lengthDelimited = (field: number, value: Uint8Array): Buffer =>
  concat(
    tag(field, WIRE_LENGTH_DELIMITED),
    varint(BigInt(value.length)),
    value,
  );

interface Header {
  /** Field 1, optional: written whenever present, even when empty. */
  fileName?: string;
  /** Field 2: left out when empty. */
  mimeType: string;
  /** Field 3: left out when zero. */
  contentSize: bigint;
}

/** The ItemHeader message (tags 1 to 3), by hand, in field order. */
function encodeHeader(header: Header): Buffer {
  const parts: Buffer[] = [];
  if (header.fileName !== undefined) {
    parts.push(lengthDelimited(1, text(header.fileName)));
  }
  if (header.mimeType !== '') {
    parts.push(lengthDelimited(2, text(header.mimeType)));
  }
  if (header.contentSize !== 0n) {
    parts.push(tag(3, WIRE_VARINT), varint(header.contentSize));
  }
  return concat(...parts);
}

/** 0x01 ‖ nonce(12) ‖ AES-GCM(headerKey, header, additionalData = [kind]). */
function sealHeader(
  contentKey: Uint8Array,
  kind: number,
  headerBytes: Uint8Array,
  nonce: Uint8Array,
): Buffer {
  const headerKey = hkdf(contentKey, text(LABELS.header));
  return concat(
    Buffer.from([VERSION]),
    nonce,
    gcmSeal(headerKey, nonce, headerBytes, Buffer.from([kind])),
  );
}

/** 0x01, then each 64 KiB chunk sealed with iv = index (11 bytes) ‖ last. */
function sealBody(contentKey: Uint8Array, plaintext: Uint8Array): Buffer {
  const bodyKey = hkdf(contentKey, text(LABELS.body));
  const chunks = Math.max(1, Math.ceil(plaintext.length / CHUNK_SIZE));
  const sealed: Buffer[] = [Buffer.from([VERSION])];
  for (let index = 0; index < chunks; index++) {
    const iv = Buffer.alloc(12);
    iv.writeBigUInt64BE(BigInt(index), 3);
    iv[11] = index === chunks - 1 ? 1 : 0;
    sealed.push(
      gcmSeal(
        bodyKey,
        iv,
        plaintext.subarray(index * CHUNK_SIZE, (index + 1) * CHUNK_SIZE),
      ),
    );
  }
  return concat(...sealed);
}

/**
 * 0x01 ‖ nonce(12) ‖ AES-GCM(wrap key, contentKey), where the wrap key =
 * HKDF(X25519(uploader private, reader public), info = label ‖ clipboard ID ‖
 * uploader public ‖ reader public).
 */
function wrapContentKey(
  contentKey: Uint8Array,
  clipboardId: string,
  uploader: KeyPair,
  reader: KeyPair,
  nonce: Uint8Array,
): Buffer {
  const shared = diffieHellman({
    privateKey: uploader.privateKey,
    publicKey: reader.publicKey,
  });
  const key = hkdf(
    shared,
    concat(
      text(LABELS.wrap),
      text(clipboardId),
      uploader.publicRaw,
      reader.publicRaw,
    ),
  );
  return concat(Buffer.from([VERSION]), nonce, gcmSeal(key, nonce, contentKey));
}

const commitment = (clipboardId: string, memberPublicKey: Uint8Array): Buffer =>
  sha256(text(LABELS.commit), text(clipboardId), memberPublicKey);

/** The first 20 bits of the digest as 4 characters of 5 bits each. */
function codeOf(digest: Uint8Array): string {
  const bits = (digest[0]! << 12) | (digest[1]! << 4) | (digest[2]! >> 4);
  return [15, 10, 5, 0]
    .map((shift) => CODE_ALPHABET.charAt((bits >> shift) & 31))
    .join('');
}

// ---------------------------------------------------------------------------
// The vectors

function deviceIdVectors() {
  return ['one', 'two', 'three'].map((n) => {
    const secret = seed(`device secret ${n}`);
    return {
      name: `device secret ${n}`,
      secretHex: hex(secret),
      id: deviceId(secret),
    };
  });
}

function headerVectors() {
  const cases: { name: string; kind: number; header: Header }[] = [
    {
      name: 'file with all three fields',
      kind: KIND.FILE,
      header: {
        fileName: 'report.pdf',
        mimeType: 'application/pdf',
        contentSize: 1234n,
      },
    },
    {
      name: 'text has no file name',
      kind: KIND.TEXT,
      header: { mimeType: 'text/plain', contentSize: 11n },
    },
    {
      name: 'image with a non-ASCII name and a size over 32 bits',
      kind: KIND.IMAGE,
      header: {
        fileName: 'résumé 📄.png',
        mimeType: 'image/png',
        contentSize: 2n ** 40n + 5n,
      },
    },
    {
      name: 'a 200-byte name needs a two-byte length',
      kind: KIND.FILE,
      header: {
        fileName: 'n'.repeat(200),
        mimeType: 'application/octet-stream',
        contentSize: 127n,
      },
    },
    {
      name: 'an empty file name is still written',
      kind: KIND.FILE,
      header: { fileName: '', mimeType: 'text/csv', contentSize: 128n },
    },
    {
      name: 'defaults are left out, so the header is empty',
      kind: KIND.SECRET,
      header: { mimeType: '', contentSize: 0n },
    },
  ];
  return cases.map(({ name, kind, header }, i) => {
    const contentKey = seed(`header content key ${i}`);
    const nonce = seed(`header nonce ${i}`, 12);
    const headerBytes = encodeHeader(header);
    return {
      name,
      contentKeyHex: hex(contentKey),
      kind,
      nonceHex: hex(nonce),
      header: {
        ...(header.fileName === undefined ? {} : { fileName: header.fileName }),
        mimeType: header.mimeType,
        contentSize: header.contentSize.toString(),
      },
      headerBytesHex: hex(headerBytes),
      sealedHex: hex(sealHeader(contentKey, kind, headerBytes, nonce)),
    };
  });
}

function blobVectors() {
  return [0, 1, 65535, 65536, 65537, 200000].map((size) => {
    const contentKey = seed(`blob content key ${size}`);
    const sealed = sealBody(contentKey, pattern(size));
    return {
      name: `${size} bytes of pattern`,
      contentKeyHex: hex(contentKey),
      size,
      sealedSize: sealed.length,
      ...(size <= 1
        ? { sealedHex: hex(sealed) }
        : {
            sealedSha256: hex(sha256(sealed)),
            sealedFirst64Hex: hex(sealed.subarray(0, 64)),
          }),
    };
  });
}

function wrapVectors() {
  const owner = keyPair('X25519', 'wrap owner key');
  const member = keyPair('X25519', 'wrap member key');
  const cases = [
    {
      name: 'the owner wraps for a member',
      clipboardId: 'clip-7Q2KXM',
      uploader: owner,
      reader: member,
    },
    {
      name: 'the member wraps for the owner, the same keys the other way',
      clipboardId: 'clip-7Q2KXM',
      uploader: member,
      reader: owner,
    },
    {
      name: 'another clipboard ID',
      clipboardId: 'clip-9ZP4E0',
      uploader: owner,
      reader: member,
    },
  ];
  return cases.map(({ name, clipboardId, uploader, reader }, i) => {
    const contentKey = seed(`wrap content key ${i}`);
    const nonce = seed(`wrap nonce ${i}`, 12);
    return {
      name,
      clipboardId,
      uploaderPrivateKeyHex: hex(uploader.privateRaw),
      uploaderPublicKeyHex: hex(uploader.publicRaw),
      readerPrivateKeyHex: hex(reader.privateRaw),
      readerPublicKeyHex: hex(reader.publicRaw),
      contentKeyHex: hex(contentKey),
      nonceHex: hex(nonce),
      wrappedHex: hex(
        wrapContentKey(contentKey, clipboardId, uploader, reader, nonce),
      ),
    };
  });
}

function commitmentVectors() {
  return [
    { name: 'one', clipboardId: 'clip-7Q2KXM' },
    { name: 'two', clipboardId: 'clip-9ZP4E0' },
  ].map(({ name, clipboardId }) => {
    const member = keyPair('X25519', `commitment member ${name}`);
    return {
      name: `commitment ${name}`,
      clipboardId,
      memberPublicKeyHex: hex(member.publicRaw),
      commitmentHex: hex(commitment(clipboardId, member.publicRaw)),
    };
  });
}

function checkCodeVectors() {
  return [false, true].map((withSigningKeys) => {
    const clipboardId = 'clip-7Q2KXM';
    const ownerPublicKey = keyPair('X25519', 'check code owner').publicRaw;
    const memberPublicKey = keyPair('X25519', 'check code member').publicRaw;
    const ownerNonce = seed('check code owner nonce');
    const signingKeys = withSigningKeys
      ? {
          owner: keyPair('Ed25519', 'check code owner signing').publicRaw,
          member: keyPair('Ed25519', 'check code member signing').publicRaw,
        }
      : undefined;
    const digest = sha256(
      text(LABELS.confirm),
      text(clipboardId),
      ownerPublicKey,
      memberPublicKey,
      ownerNonce,
      ...(signingKeys ? [signingKeys.owner, signingKeys.member] : []),
    );
    return {
      name: withSigningKeys
        ? 'an own-device join that adds both signing keys'
        : 'without signing keys',
      clipboardId,
      ownerPublicKeyHex: hex(ownerPublicKey),
      memberPublicKeyHex: hex(memberPublicKey),
      ownerNonceHex: hex(ownerNonce),
      ...(signingKeys
        ? {
            signingKeys: {
              ownerHex: hex(signingKeys.owner),
              memberHex: hex(signingKeys.member),
            },
          }
        : {}),
      digestHex: hex(digest),
      code: codeOf(digest),
    };
  });
}

function signatureVectors() {
  return [
    { name: 'one', clipboardId: 'clip-7Q2KXM' },
    { name: 'two', clipboardId: 'clip-9ZP4E0' },
  ].map(({ name, clipboardId }) => {
    const signer = keyPair('Ed25519', `signing key ${name}`);
    const id = deviceId(seed(`signing device secret ${name}`));
    const ownerClipboardKey = keyPair('X25519', `signed owner key ${name}`);
    const memberClipboardKey = keyPair('X25519', `signed member key ${name}`);
    const ownerMessage = concat(
      text(LABELS.ownerKey),
      text(id),
      ownerClipboardKey.publicRaw,
    );
    const memberMessage = concat(
      text(LABELS.memberKey),
      text(clipboardId),
      text(id),
      memberClipboardKey.publicRaw,
    );
    return {
      name: `signing key ${name}`,
      seedHex: hex(signer.privateRaw),
      publicKeyHex: hex(signer.publicRaw),
      deviceId: id,
      owner: {
        clipboardPublicKeyHex: hex(ownerClipboardKey.publicRaw),
        signatureHex: hex(sign(null, ownerMessage, signer.privateKey)),
      },
      member: {
        clipboardId,
        clipboardPublicKeyHex: hex(memberClipboardKey.publicRaw),
        signatureHex: hex(sign(null, memberMessage, signer.privateKey)),
      },
    };
  });
}

selfCheck();

const vectors = {
  description:
    'Test vectors for the clipboard.now crypto protocol, version 1, made by packages/crypto/scripts/make-vectors.ts with node:crypto alone. Every byte string is lowercase hex (fields ending in Hex, and sealedSha256). Every key, nonce and secret is given in hex: they were made as SHA-256("vector " + <internal seed label>) cut to size, and the label is not necessarily the name of the entry. A blob plaintext is pattern(size): byte i is i % 251. sealedFirst64Hex is the first 64 bytes of the sealed blob.',
  deviceId: deviceIdVectors(),
  header: headerVectors(),
  blob: blobVectors(),
  wrap: wrapVectors(),
  commitment: commitmentVectors(),
  checkCode: checkCodeVectors(),
  signatures: signatureVectors(),
};

mkdirSync(new URL('./', OUTPUT), { recursive: true });
writeFileSync(OUTPUT, `${JSON.stringify(vectors, null, 2)}\n`);
