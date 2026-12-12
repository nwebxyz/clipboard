import { createHash, createPublicKey, verify } from 'node:crypto';
import { expect, test } from 'vitest';
import { concatBytes, randomBytes, toBase32Lower, utf8 } from './bytes.js';
import {
  deviceIdFromSecret,
  generateDeviceSecret,
  generateSigningKeyPair,
  signMemberKey,
  signOwnerKey,
  verifyMemberKey,
  verifyOwnerKey,
} from './device.js';

test('device ID is the first 16 bytes of SHA-256(label ‖ secret) in base32', async () => {
  const secret = new Uint8Array(32).fill(7);
  const digest = createHash('sha256')
    .update('clipboard.now device v1')
    .update(secret)
    .digest();
  const id = await deviceIdFromSecret(secret);
  expect(id).toBe(toBase32Lower(new Uint8Array(digest.subarray(0, 16))));
  expect(id).toMatch(/^[a-z2-7]{26}$/);
});

test('signing private key is not extractable and the public key is 32 bytes', async () => {
  const pair = await generateSigningKeyPair();
  expect(pair.privateKey.extractable).toBe(false);
  expect(pair.publicKey).toHaveLength(32);
});

test('owner and member signatures verify only for what they cover', async () => {
  const pair = await generateSigningKeyPair();
  const key = randomBytes(32);
  const sig = await signMemberKey(
    pair.privateKey,
    'clip-1',
    'a'.repeat(26),
    key,
  );
  expect(
    await verifyMemberKey(pair.publicKey, sig, 'clip-1', 'a'.repeat(26), key),
  ).toBe(true);
  expect(
    await verifyMemberKey(pair.publicKey, sig, 'clip-2', 'a'.repeat(26), key),
  ).toBe(false);
  expect(
    await verifyMemberKey(pair.publicKey, sig, 'clip-1', 'b'.repeat(26), key),
  ).toBe(false);
  const ownerSig = await signOwnerKey(pair.privateKey, 'a'.repeat(26), key);
  expect(
    await verifyOwnerKey(pair.publicKey, ownerSig, 'a'.repeat(26), key),
  ).toBe(true);
  expect(
    await verifyMemberKey(
      pair.publicKey,
      ownerSig,
      'clip-1',
      'a'.repeat(26),
      key,
    ),
  ).toBe(false);
});

// Checks the signed bytes with Node's own Ed25519, not our verify functions, so
// the layout in docs/joining.md is pinned independently of the implementation.
function nodeVerify(
  publicKey: Uint8Array,
  signature: Uint8Array,
  message: Uint8Array,
): boolean {
  const spkiPrefix = Uint8Array.from([
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
  ]);
  const key = createPublicKey({
    key: Buffer.from(concatBytes(spkiPrefix, publicKey)),
    format: 'der',
    type: 'spki',
  });
  return verify(null, message, key, signature);
}

test('the owner signature covers label ‖ device ID ‖ clipboard public key', async () => {
  const pair = await generateSigningKeyPair();
  const key = randomBytes(32);
  const deviceId = 'a'.repeat(26);
  const sig = await signOwnerKey(pair.privateKey, deviceId, key);
  const message = concatBytes(
    utf8('clipboard.now owner key v1'),
    utf8(deviceId),
    key,
  );
  expect(nodeVerify(pair.publicKey, sig, message)).toBe(true);
});

test('the member signature covers label ‖ clipboard ID ‖ device ID ‖ clipboard public key', async () => {
  const pair = await generateSigningKeyPair();
  const key = randomBytes(32);
  const deviceId = 'a'.repeat(26);
  const sig = await signMemberKey(pair.privateKey, 'clip-1', deviceId, key);
  const message = concatBytes(
    utf8('clipboard.now member key v1'),
    utf8('clip-1'),
    utf8(deviceId),
    key,
  );
  expect(nodeVerify(pair.publicKey, sig, message)).toBe(true);
});

test('a signature from another signing key, or over another public key, fails', async () => {
  const pair = await generateSigningKeyPair();
  const other = await generateSigningKeyPair();
  const key = randomBytes(32);
  const deviceId = 'a'.repeat(26);
  const sig = await signOwnerKey(pair.privateKey, deviceId, key);
  expect(await verifyOwnerKey(other.publicKey, sig, deviceId, key)).toBe(false);
  expect(
    await verifyOwnerKey(pair.publicKey, sig, deviceId, randomBytes(32)),
  ).toBe(false);
});

test('verifying never throws on a malformed key or signature', async () => {
  const pair = await generateSigningKeyPair();
  const key = randomBytes(32);
  const deviceId = 'a'.repeat(26);
  const sig = await signOwnerKey(pair.privateKey, deviceId, key);
  const short = new Uint8Array(5);
  expect(await verifyOwnerKey(short, sig, deviceId, key)).toBe(false);
  expect(await verifyOwnerKey(new Uint8Array(0), sig, deviceId, key)).toBe(
    false,
  );
  expect(await verifyOwnerKey(pair.publicKey, short, deviceId, key)).toBe(
    false,
  );
  expect(
    await verifyMemberKey(pair.publicKey, sig.slice(1), 'c', deviceId, key),
  ).toBe(false);
});

test('a device secret is 32 random bytes and gives a stable device ID', async () => {
  const secret = generateDeviceSecret();
  expect(secret).toHaveLength(32);
  expect(await deviceIdFromSecret(secret)).toBe(
    await deviceIdFromSecret(secret),
  );
  expect(await deviceIdFromSecret(secret)).not.toBe(
    await deviceIdFromSecret(generateDeviceSecret()),
  );
});
