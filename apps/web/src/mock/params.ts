import {
  CLIPBOARD_MAX_LIFETIME,
  HOUR,
  MINUTE,
  SECOND,
} from '@clipboard/config';
import { defaultOptions } from './server/limits.js';

/*
 * The mock's URL parameters (the spec's "Switching user" and "Timers"):
 *
 * - `?user=anonymous` opens the page logged out; otherwise it's Sam.
 * - `?idle=2m` and `?life=5m` set the clipboard idle TTL and lifetime, so a
 *   demo reaches "Closing soon" and "Closing" without waiting. A duration is
 *   a positive whole number of `s`, `m` or `h`, up to a day; anything else
 *   leaves the suggested hosted value.
 * - `?network=busy` takes the page's network as holding as many streams as
 *   it may: the page's stream is refused with REASON_STREAM_LIMIT, so the
 *   demo shows the network busy. The fake devices' streams, open by then,
 *   stay.
 */

export interface MockParams {
  user: 'sam' | 'anonymous';
  idleTtlMs: number;
  lifetimeMs: number;
  networkBusy: boolean;
}

const UNIT_MS = { s: SECOND, m: MINUTE, h: HOUR } as const;

/**
 * The longest a parameter may set: CLIPBOARD_MAX_LIFETIME, a day, well inside
 * what a timer can wait.
 */
const MAX_MS = CLIPBOARD_MAX_LIFETIME;

function durationOf(value: string | null): number | undefined {
  const m = value === null ? null : /^([1-9]\d*)([smh])$/.exec(value);
  if (m === null) return undefined;
  const ms = Number(m[1]) * UNIT_MS[m[2] as keyof typeof UNIT_MS];
  return ms <= MAX_MS ? ms : undefined;
}

export function readMockParams(search: string): MockParams {
  const q = new URLSearchParams(search);
  const hosted = defaultOptions();
  return {
    user: q.get('user') === 'anonymous' ? 'anonymous' : 'sam',
    idleTtlMs: durationOf(q.get('idle')) ?? hosted.idleTtlMs,
    lifetimeMs: durationOf(q.get('life')) ?? hosted.lifetimeMs,
    networkBusy: q.get('network') === 'busy',
  };
}
