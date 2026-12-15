import { create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { type Clipboard, ClipboardSchema } from '@clipboard/proto-gen';
import { expect, test } from 'vitest';
import {
  atLifetimeCap,
  extendTargetMs,
  idleTtlOfNewClipboard,
  lifetimeMs,
  nextIdleExpiryMs,
  remainingMs,
} from './timing.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** An arbitrary opening time, with a non-zero millisecond part so a lost fraction shows. */
const T = 1_800_000_000_123;

/** A clipboard opened at `T`, idle for `idleMs` and living at most `maxMs`. */
function clipboard(idleMs: number, maxMs: number): Clipboard {
  return create(ClipboardSchema, {
    createdAt: timestampFromMs(T),
    idleExpiresAt: timestampFromMs(T + idleMs),
    maxExpiresAt: timestampFromMs(T + maxMs),
  });
}

/** The state `CreateClipboard` returns: idle expiry 10 minutes out, maximum 24 hours out. */
const fresh = clipboard(10 * MINUTE, 24 * HOUR);

test('lifetimeMs is the time from opening to the maximum expiry', () => {
  expect(lifetimeMs(fresh)).toBe(24 * HOUR);
});

test('idleTtlOfNewClipboard is the time from opening to the idle expiry', () => {
  expect(idleTtlOfNewClipboard(fresh)).toBe(10 * MINUTE);
});

test('extendTargetMs moves the idle expiry a full idle TTL from now', () => {
  expect(extendTargetMs(T + 3 * MINUTE, 10 * MINUTE, fresh)).toBe(
    T + 13 * MINUTE,
  );
});

test('extendTargetMs never goes past the maximum expiry', () => {
  const now = T + 24 * HOUR - 4 * MINUTE;
  expect(extendTargetMs(now, 10 * MINUTE, fresh)).toBe(T + 24 * HOUR);
});

test('extendTargetMs lands exactly on the maximum expiry when it fits exactly', () => {
  const now = T + 24 * HOUR - 10 * MINUTE;
  expect(extendTargetMs(now, 10 * MINUTE, fresh)).toBe(T + 24 * HOUR);
});

test('atLifetimeCap is true once the idle expiry has reached the maximum expiry', () => {
  expect(atLifetimeCap(clipboard(24 * HOUR, 24 * HOUR))).toBe(true);
});

test('atLifetimeCap is true when the idle expiry is somehow past the maximum expiry', () => {
  expect(atLifetimeCap(clipboard(24 * HOUR + 1, 24 * HOUR))).toBe(true);
});

test('atLifetimeCap is false while the idle expiry is before the maximum expiry', () => {
  expect(atLifetimeCap(fresh)).toBe(false);
  expect(atLifetimeCap(clipboard(24 * HOUR - 1, 24 * HOUR))).toBe(false);
});

test('nextIdleExpiryMs is the last activity plus the idle TTL', () => {
  expect(nextIdleExpiryMs(T, 10 * MINUTE, T + 24 * HOUR)).toBe(T + 10 * MINUTE);
});

test('nextIdleExpiryMs never goes past the maximum expiry', () => {
  expect(nextIdleExpiryMs(T, 10 * MINUTE, T + 5 * MINUTE)).toBe(T + 5 * MINUTE);
});

test('remainingMs is the time until the idle expiry', () => {
  expect(remainingMs(T + 4 * MINUTE, fresh)).toBe(6 * MINUTE);
  expect(remainingMs(T, fresh)).toBe(10 * MINUTE);
});

test('remainingMs never goes below zero', () => {
  expect(remainingMs(T + 10 * MINUTE, fresh)).toBe(0);
  expect(remainingMs(T + 10 * MINUTE + 1, fresh)).toBe(0);
  expect(remainingMs(T + 48 * HOUR, fresh)).toBe(0);
});

test('remainingMs stops at the maximum expiry even if the idle expiry is later', () => {
  const odd = clipboard(30 * MINUTE, 20 * MINUTE);
  expect(remainingMs(T + 5 * MINUTE, odd)).toBe(15 * MINUTE);
  expect(remainingMs(T + 25 * MINUTE, odd)).toBe(0);
});

type Field = 'created_at' | 'idle_expires_at' | 'max_expires_at';

/** The fresh clipboard with one timestamp taken away. */
function without(field: Field): Clipboard {
  return create(ClipboardSchema, {
    createdAt: field === 'created_at' ? undefined : fresh.createdAt,
    idleExpiresAt:
      field === 'idle_expires_at' ? undefined : fresh.idleExpiresAt,
    maxExpiresAt: field === 'max_expires_at' ? undefined : fresh.maxExpiresAt,
  });
}

/** Each function that reads a clipboard, with the timestamps it needs. */
const READERS: [string, (c: Clipboard) => unknown, Field[]][] = [
  ['lifetimeMs', lifetimeMs, ['created_at', 'max_expires_at']],
  [
    'idleTtlOfNewClipboard',
    idleTtlOfNewClipboard,
    ['created_at', 'idle_expires_at'],
  ],
  ['extendTargetMs', (c) => extendTargetMs(T, MINUTE, c), ['max_expires_at']],
  ['atLifetimeCap', atLifetimeCap, ['idle_expires_at', 'max_expires_at']],
  [
    'remainingMs',
    (c) => remainingMs(T, c),
    ['idle_expires_at', 'max_expires_at'],
  ],
];

test.each(READERS)(
  '%s refuses a clipboard that lacks a timestamp it needs, instead of reading it as the epoch',
  (_name, read, needs) => {
    for (const field of needs) {
      expect(() => read(without(field))).toThrow(field);
    }
  },
);
