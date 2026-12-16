import { randomBytes, toBase32Lower } from '@clipboard/crypto';

/** 16 random bytes: no one can guess another tab's stream. */
const STREAM_ID_BYTES = 16;

/** A new stream ID: 26 characters of lowercase base32, like a device ID. */
export function newStreamId(): string {
  return toBase32Lower(randomBytes(STREAM_ID_BYTES));
}

/** Whether `id` could be a stream ID at all: anything else isn't looked up. */
export function isStreamId(id: string): boolean {
  return /^[a-z2-7]{26}$/.test(id);
}
