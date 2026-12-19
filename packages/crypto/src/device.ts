import { concatBytes, randomBytes, toBase32Lower, utf8 } from './bytes';
import { LABELS } from './labels';

const DEVICE_SECRET_BYTES = 32;
const DEVICE_ID_BYTES = 16;
/** A device ID is 16 bytes in base32: 26 characters. */
const DEVICE_ID_CHARS = 26;
const PUBLIC_KEY_BYTES = 32;
const SIGNATURE_BYTES = 64;
const ED25519 = { name: 'Ed25519' } as const;

/** A device's long-term signing key. The private half can't be exported. */
export interface SigningKeyPair {
  privateKey: CryptoKey;
  /** Raw Ed25519 public key, 32 bytes. */
  publicKey: Uint8Array;
}

/** A fresh device secret: 32 random bytes. It's a credential, never a key. */
export function generateDeviceSecret(): Uint8Array<ArrayBuffer> {
  return randomBytes(DEVICE_SECRET_BYTES);
}

/**
 * The device ID: the first 16 bytes of SHA-256("clipboard.now device v1" ‖
 * secret) in lowercase base32 (26 characters). Knowing it gives nothing.
 * Throws a `RangeError` unless the secret is 32 bytes.
 */
export async function deviceIdFromSecret(secret: Uint8Array): Promise<string> {
  if (secret.length !== DEVICE_SECRET_BYTES) {
    throw new RangeError('Invalid device secret');
  }
  const digest = await crypto.subtle.digest(
    'SHA-256',
    concatBytes(utf8(LABELS.device), secret),
  );
  return toBase32Lower(new Uint8Array(digest, 0, DEVICE_ID_BYTES));
}

/** A new Ed25519 key pair whose private key is non-extractable. */
export async function generateSigningKeyPair(): Promise<SigningKeyPair> {
  const pair = await crypto.subtle.generateKey(ED25519, false, [
    'sign',
    'verify',
  ]);
  const publicKey = new Uint8Array(
    await crypto.subtle.exportKey('raw', pair.publicKey),
  );
  return { privateKey: pair.privateKey, publicKey };
}

async function sign(
  key: CryptoKey,
  message: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.sign(ED25519, key, message));
}

/**
 * Every ID in a signed message is exactly 26 characters, and every key 32 bytes:
 * the fixed sizes that give the message one reading. An ID is checked in bytes
 * as well, so a 26-character ID of wide characters isn't 26 bytes by accident.
 */
function isDeviceId(id: string): boolean {
  return id.length === DEVICE_ID_CHARS && utf8(id).length === DEVICE_ID_CHARS;
}

function assertDeviceId(id: string): void {
  if (!isDeviceId(id)) {
    throw new RangeError('Invalid device ID');
  }
}

function assertPublicKey(key: Uint8Array): void {
  if (key.length !== PUBLIC_KEY_BYTES) {
    throw new RangeError('Invalid public key');
  }
}

/** Never throws: a bad signature or a malformed key is just `false`. */
async function verify(
  signingPublicKey: Uint8Array,
  signature: Uint8Array,
  message: Uint8Array<ArrayBuffer>,
): Promise<boolean> {
  if (
    signingPublicKey.length !== PUBLIC_KEY_BYTES ||
    signature.length !== SIGNATURE_BYTES
  ) {
    return false;
  }
  try {
    // Copies, taken before the first await so the inputs can be any view and
    // can't change while this waits.
    const keyBytes = new Uint8Array(signingPublicKey);
    const signatureBytes = new Uint8Array(signature);
    const key = await crypto.subtle.importKey('raw', keyBytes, ED25519, false, [
      'verify',
    ]);
    return await crypto.subtle.verify(ED25519, key, signatureBytes, message);
  } catch {
    return false;
  }
}

function ownerKeyMessage(
  ownerDeviceId: string,
  ownerClipboardPublicKey: Uint8Array,
): Uint8Array<ArrayBuffer> {
  return concatBytes(
    utf8(LABELS.ownerKey),
    utf8(ownerDeviceId),
    ownerClipboardPublicKey,
  );
}

function memberKeyMessage(
  clipboardId: string,
  deviceId: string,
  memberClipboardPublicKey: Uint8Array,
): Uint8Array<ArrayBuffer> {
  return concatBytes(
    utf8(LABELS.memberKey),
    utf8(clipboardId),
    utf8(deviceId),
    memberClipboardPublicKey,
  );
}

/**
 * Signs an owner's clipboard public key with its device signing key. Throws a
 * `RangeError` unless the device ID is 26 characters and the key 32 bytes.
 */
export async function signOwnerKey(
  key: CryptoKey,
  ownerDeviceId: string,
  ownerClipboardPublicKey: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  assertDeviceId(ownerDeviceId);
  assertPublicKey(ownerClipboardPublicKey);
  return sign(key, ownerKeyMessage(ownerDeviceId, ownerClipboardPublicKey));
}

/**
 * Checks `signOwnerKey`'s signature. Never throws: a signature that isn't 64
 * bytes, a public key that isn't 32, or a device ID that isn't 26 characters is
 * just `false`.
 */
export async function verifyOwnerKey(
  signingPublicKey: Uint8Array,
  signature: Uint8Array,
  ownerDeviceId: string,
  ownerClipboardPublicKey: Uint8Array,
): Promise<boolean> {
  if (
    !isDeviceId(ownerDeviceId) ||
    ownerClipboardPublicKey.length !== PUBLIC_KEY_BYTES
  ) {
    return false;
  }
  return verify(
    signingPublicKey,
    signature,
    ownerKeyMessage(ownerDeviceId, ownerClipboardPublicKey),
  );
}

/**
 * Signs a member's clipboard public key for one clipboard and device. Throws a
 * `RangeError` unless the device ID is 26 characters and the key 32 bytes. The
 * clipboard ID is issued by the server and has no fixed size.
 */
export async function signMemberKey(
  key: CryptoKey,
  clipboardId: string,
  deviceId: string,
  memberClipboardPublicKey: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  assertDeviceId(deviceId);
  assertPublicKey(memberClipboardPublicKey);
  return sign(
    key,
    memberKeyMessage(clipboardId, deviceId, memberClipboardPublicKey),
  );
}

/**
 * Checks `signMemberKey`'s signature. Never throws: a signature that isn't 64
 * bytes, a public key that isn't 32, or a device ID that isn't 26 characters is
 * just `false`.
 */
export async function verifyMemberKey(
  signingPublicKey: Uint8Array,
  signature: Uint8Array,
  clipboardId: string,
  deviceId: string,
  memberClipboardPublicKey: Uint8Array,
): Promise<boolean> {
  if (
    !isDeviceId(deviceId) ||
    memberClipboardPublicKey.length !== PUBLIC_KEY_BYTES
  ) {
    return false;
  }
  return verify(
    signingPublicKey,
    signature,
    memberKeyMessage(clipboardId, deviceId, memberClipboardPublicKey),
  );
}
