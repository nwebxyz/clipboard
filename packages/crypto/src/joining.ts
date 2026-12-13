import { CODE_ALPHABET } from './alphabet.js';
import { bytesEqual, concatBytes, randomBytes, utf8 } from './bytes.js';
import { LABELS } from './labels.js';

const KEY_BYTES = 32;
const NONCE_BYTES = 32;
const COMMITMENT_BYTES = 32;
const CODE_CHARACTERS = 4;
const BITS_PER_CHARACTER = 5;
/** 4 characters of 5 bits each, from the top of the digest. */
const CODE_BITS = CODE_CHARACTERS * BITS_PER_CHARACTER;

/**
 * The commitment to a joining device's key: SHA-256("clipboard.now commit v1" ‖
 * clipboard ID ‖ member public key), 32 bytes. The joining device sends it
 * before it reveals the key, so the owner can later check that the key it was
 * shown is the one the device committed to. The key is 32 bytes, so the ID
 * can't be read two ways.
 *
 * Throws a `RangeError` for a key that isn't 32 bytes.
 */
export async function keyCommitment(
  clipboardId: string,
  memberPublicKey: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  if (memberPublicKey.length !== KEY_BYTES) {
    throw new RangeError('Invalid public key');
  }
  // Copied before the await, so the caller can't change the inputs in between.
  const preimage = concatBytes(
    utf8(LABELS.commit),
    utf8(clipboardId),
    memberPublicKey,
  );
  return new Uint8Array(await crypto.subtle.digest('SHA-256', preimage));
}

/**
 * Whether `commitment` is the commitment to `memberPublicKey` in this
 * clipboard. A key or commitment of the wrong length is `false`, not an error.
 */
export async function commitmentMatches(
  commitment: Uint8Array,
  clipboardId: string,
  memberPublicKey: Uint8Array,
): Promise<boolean> {
  if (
    commitment.length !== COMMITMENT_BYTES ||
    memberPublicKey.length !== KEY_BYTES
  ) {
    return false;
  }
  // A copy, so the input can be any view and can't change during the await.
  const expected = new Uint8Array(commitment);
  return bytesEqual(
    expected,
    await keyCommitment(clipboardId, memberPublicKey),
  );
}

/** The owner's random value for one join: 32 bytes from the platform CSPRNG. */
export function generateOwnerNonce(): Uint8Array<ArrayBuffer> {
  return randomBytes(NONCE_BYTES);
}

/** What both devices work out the check code from. */
export interface CheckCodeInput {
  clipboardId: string;
  /** Raw X25519 public key of the owner, 32 bytes. */
  ownerPublicKey: Uint8Array;
  /** Raw X25519 public key of the joining device, 32 bytes. */
  memberPublicKey: Uint8Array;
  /** The owner's random value for this join, 32 bytes. */
  ownerNonce: Uint8Array;
  /**
   * The two devices' long-term Ed25519 public keys (32 bytes each). Added for
   * every join between two of the account's own devices, whether or not they
   * trust each other.
   */
  signingKeys?: { owner: Uint8Array; member: Uint8Array };
}

/**
 * The first 20 bits of a digest as 4 characters of the code alphabet, 5 bits at
 * a time from the highest. Takes the first 3 bytes (24 bits) and ignores the
 * low 4 bits of the third and every byte after it.
 *
 * Throws a `RangeError` for a digest shorter than 3 bytes.
 */
export function codeFromDigest(digest: Uint8Array): string {
  if (digest.length * 8 < CODE_BITS) {
    throw new RangeError('Digest too short');
  }
  // 24 bits in a 32-bit integer, so the shifts below can't overflow.
  const first24 = (digest[0]! << 16) | (digest[1]! << 8) | digest[2]!;
  const bits = first24 >>> (24 - CODE_BITS);
  let code = '';
  for (let i = CODE_CHARACTERS - 1; i >= 0; i--) {
    code += CODE_ALPHABET.charAt((bits >>> (i * BITS_PER_CHARACTER)) & 31);
  }
  return code;
}

/**
 * The 4-character check code both devices show while a join waits: the first 20
 * bits of SHA-256("clipboard.now confirm v1" ‖ clipboard ID ‖ owner public key
 * ‖ member public key ‖ owner nonce [‖ owner signing key ‖ member signing
 * key]), shown in the code alphabet. The owner nonce and every key are 32
 * bytes, so each is read at one place.
 *
 * Throws a `RangeError` for a key or nonce that isn't 32 bytes.
 */
export async function checkCode(input: CheckCodeInput): Promise<string> {
  const { ownerPublicKey, memberPublicKey, ownerNonce, signingKeys } = input;
  const fixedLength = [
    ownerPublicKey,
    memberPublicKey,
    ownerNonce,
    ...(signingKeys ? [signingKeys.owner, signingKeys.member] : []),
  ];
  if (fixedLength.some((part) => part.length !== KEY_BYTES)) {
    throw new RangeError('Invalid check code input');
  }
  // Copied before the await, so the caller can't change the inputs in between.
  const preimage = concatBytes(
    utf8(LABELS.confirm),
    utf8(input.clipboardId),
    ownerPublicKey,
    memberPublicKey,
    ownerNonce,
    ...(signingKeys ? [signingKeys.owner, signingKeys.member] : []),
  );
  return codeFromDigest(
    new Uint8Array(await crypto.subtle.digest('SHA-256', preimage)),
  );
}
