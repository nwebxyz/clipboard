import { describe, expect, test } from 'vitest';
import { clipboardOf } from '../client/testing/engine.js';
import { readMockParams } from './params.js';
import { openPage } from './testing/page.js';

/*
 * The mock's URL parameters (the spec's "Switching user" and "Timers"):
 * `?user=anonymous` starts logged out, `?idle=` and `?life=` shorten the
 * clipboard timers, in s, m or h.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe('the mock parameters', () => {
  test('?user=anonymous&idle=2m: anonymous, 2 minutes idle, the hosted lifetime', () => {
    expect(readMockParams('?user=anonymous&idle=2m')).toEqual({
      user: 'anonymous',
      idleTtlMs: 120_000,
      lifetimeMs: 24 * HOUR,
    });
  });

  test('none: Sam, with the suggested hosted timers', () => {
    expect(readMockParams('')).toEqual({
      user: 'sam',
      idleTtlMs: 10 * MINUTE,
      lifetimeMs: 24 * HOUR,
    });
  });

  test('every unit, and values that are not durations are left out', () => {
    expect(readMockParams('idle=90s&life=5m')).toMatchObject({
      idleTtlMs: 90_000,
      lifetimeMs: 5 * MINUTE,
    });
    expect(readMockParams('?life=2h')).toMatchObject({ lifetimeMs: 2 * HOUR });
    for (const bad of ['0m', '-1m', '5', '5d', 'm', '1.5m', '25h', '']) {
      expect(readMockParams(`?idle=${bad}`).idleTtlMs).toBe(10 * MINUTE);
    }
    expect(readMockParams('?user=someone').user).toBe('sam');
  });

  test('the timers reach the mock server, and the backend says it is a demo', async () => {
    const { backend, page } = await openPage('?user=anonymous&idle=2m&life=5m');
    expect(backend.demoLabel).toBe('Demo · nothing leaves this tab');
    const id = await page.startClipboard([]);
    const c = clipboardOf(page, id);
    expect(c.idleTtlMs).toBe(2 * MINUTE);
    const created = Number(c.clipboard.createdAt?.seconds ?? 0n);
    const max = Number(c.clipboard.maxExpiresAt?.seconds ?? 0n);
    expect((max - created) * 1000).toBe(5 * MINUTE);
  });
});
