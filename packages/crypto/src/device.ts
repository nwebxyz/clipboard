import { concatBytes, randomBytes, toBase32Lower, utf8 } from './bytes.js';
import { LABELS } from './labels.js';

const DEVICE_SECRET_BYTES = 32;
const DEVICE_ID_BYTES = 16;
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
 */
export async function deviceIdFromSecret(secret: Uint8Array): Promise<string> {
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

/** Never throws: a bad signature or a malformed key is just `false`. */
async function verify(
  signingPublicKey: Uint8Array,
  signature: Uint8Array,
  message: Uint8Array<ArrayBuffer>,
): Promise<boolean> {
  try {
    // Copies, so the inputs can be any view and can't change during the awaits.
    const key = await crypto.subtle.importKey(
      'raw',
      new Uint8Array(signingPublicKey),
      ED25519,
      false,
      ['verify'],
    );
    return await crypto.subtle.verify(
      ED25519,
      key,
      new Uint8Array(signature),
      message,
    );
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

/** Signs an owner's clipboard public key with its device signing key. */
export function signOwnerKey(
  key: CryptoKey,
  ownerDeviceId: string,
  ownerClipboardPublicKey: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  return sign(key, ownerKeyMessage(ownerDeviceId, ownerClipboardPublicKey));
}

export function verifyOwnerKey(
  signingPublicKey: Uint8Array,
  signature: Uint8Array,
  ownerDeviceId: string,
  ownerClipboardPublicKey: Uint8Array,
): Promise<boolean> {
  return verify(
    signingPublicKey,
    signature,
    ownerKeyMessage(ownerDeviceId, ownerClipboardPublicKey),
  );
}

/** Signs a member's clipboard public key for one clipboard and device. */
export function signMemberKey(
  key: CryptoKey,
  clipboardId: string,
  deviceId: string,
  memberClipboardPublicKey: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  return sign(
    key,
    memberKeyMessage(clipboardId, deviceId, memberClipboardPublicKey),
  );
}

export function verifyMemberKey(
  signingPublicKey: Uint8Array,
  signature: Uint8Array,
  clipboardId: string,
  deviceId: string,
  memberClipboardPublicKey: Uint8Array,
): Promise<boolean> {
  return verify(
    signingPublicKey,
    signature,
    memberKeyMessage(clipboardId, deviceId, memberClipboardPublicKey),
  );
}
