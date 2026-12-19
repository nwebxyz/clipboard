import { type Timestamp, timestampMs } from '@bufbuild/protobuf/wkt';
import type { Clipboard } from '@clipboard/proto-gen';

/*
 * Clipboard timing: pure functions of timestamps. Every time is epoch milliseconds, and the caller
 * owns the clock and the timers. Lifetimes and TTLs (`CLIPBOARD_IDLE_TTL`, `CLIPBOARD_MAX_LIFETIME`)
 * come in as arguments or are read back from the clipboard itself, never written here.
 */

/** A timestamp as epoch milliseconds. A clipboard without it is malformed, so this throws rather than read it as the epoch. */
function msOf(timestamp: Timestamp | undefined, field: string): number {
  if (timestamp === undefined) {
    throw new Error(`clipboard has no ${field}`);
  }
  return timestampMs(timestamp);
}

/** How long a clipboard may live in total: `max_expires_at - created_at`. This is `CLIPBOARD_MAX_LIFETIME`. */
export function lifetimeMs(c: Clipboard): number {
  return (
    msOf(c.maxExpiresAt, 'max_expires_at') - msOf(c.createdAt, 'created_at')
  );
}

/**
 * The idle TTL a clipboard was opened with: `idle_expires_at - created_at`. This is
 * `CLIPBOARD_IDLE_TTL`, but only on the `CreateClipboard` response: any later activity or
 * extension moves `idle_expires_at`, and the difference is then no longer the TTL.
 */
export function idleTtlOfNewClipboard(c: Clipboard): number {
  return (
    msOf(c.idleExpiresAt, 'idle_expires_at') - msOf(c.createdAt, 'created_at')
  );
}

/**
 * Where `ExtendClipboard` moves the idle expiry: a full idle TTL from now, never past the maximum
 * expiry. At the cap it returns the maximum expiry, which changes nothing.
 */
export function extendTargetMs(
  nowMs: number,
  idleTtlMs: number,
  c: Clipboard,
): number {
  return Math.min(nowMs + idleTtlMs, msOf(c.maxExpiresAt, 'max_expires_at'));
}

/** Whether the idle expiry has reached the maximum expiry, so extending can't add anything. */
export function atLifetimeCap(c: Clipboard): boolean {
  return (
    msOf(c.idleExpiresAt, 'idle_expires_at') >=
    msOf(c.maxExpiresAt, 'max_expires_at')
  );
}

/**
 * Milliseconds until the clipboard closes, never negative: the sooner of the idle expiry and the
 * maximum expiry, minus now. The API never sets the idle expiry past the maximum, but taking the
 * sooner of the two keeps a countdown from running longer than the clipboard can.
 */
export function remainingMs(nowMs: number, c: Clipboard): number {
  const closesAt = Math.min(
    msOf(c.idleExpiresAt, 'idle_expires_at'),
    msOf(c.maxExpiresAt, 'max_expires_at'),
  );
  return Math.max(0, closesAt - nowMs);
}

/**
 * The idle expiry after activity at `lastActivityMs`: a full idle TTL later, never past the
 * maximum expiry.
 */
export function nextIdleExpiryMs(
  lastActivityMs: number,
  idleTtlMs: number,
  maxExpiresAtMs: number,
): number {
  return Math.min(lastActivityMs + idleTtlMs, maxExpiresAtMs);
}
