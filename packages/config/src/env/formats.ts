import {
  type Bytes,
  GiB,
  HOUR,
  KiB,
  MiB,
  type Milliseconds,
  MINUTE,
  SECOND,
} from '../units';

/*
 * The value formats of the API's env vars (docs/configuration.md): sizes in
 * powers of 1024 ("10MB" is 10 MiB), durations with a unit, and rates as an
 * amount per period. Each parser returns undefined for anything else.
 */

/** A rate limit: at most `amount` (calls, or bytes) per `period`. */
export interface RateLimit {
  readonly amount: number;
  readonly period: Milliseconds;
}

const SIZE_UNITS: Readonly<Record<string, Bytes>> = {
  '': 1,
  kb: KiB,
  mb: MiB,
  gb: GiB,
};

const DURATION_UNITS: Readonly<Record<string, Milliseconds>> = {
  s: SECOND,
  m: MINUTE,
  h: HOUR,
  d: 24 * HOUR,
};

/** Bytes, or a whole number with KB, MB or GB: `123`, `8KB`, `10GB`. */
export function parseSize(text: string): Bytes | undefined {
  const match = /^(\d+)(kb|mb|gb)?$/i.exec(text);
  if (!match) {
    return undefined;
  }
  const unit = SIZE_UNITS[(match[2] ?? '').toLowerCase()];
  if (unit === undefined) {
    return undefined;
  }
  const value = Number(match[1]) * unit;
  return Number.isSafeInteger(value) ? value : undefined;
}

/** A whole, positive number with s, m, h or d: `30s`, `10m`, `7d`. */
export function parseDuration(text: string): Milliseconds | undefined {
  const match = /^(\d+)([smhd])$/.exec(text);
  if (!match) {
    return undefined;
  }
  const amount = Number(match[1]);
  const unit = DURATION_UNITS[match[2]!];
  if (amount === 0 || unit === undefined) {
    return undefined;
  }
  return amount * unit;
}

/**
 * `<amount>/<duration>`: a count (`600/1m`), or for byte limits a size
 * (`10GB/1h`). The amount is at least 1.
 */
export function parseRate(
  text: string,
  amount: 'count' | 'size',
): RateLimit | undefined {
  const slash = text.indexOf('/');
  if (slash < 0) {
    return undefined;
  }
  const amountText = text.slice(0, slash);
  const value =
    amount === 'size'
      ? parseSize(amountText)
      : /^\d+$/.test(amountText)
        ? Number(amountText)
        : undefined;
  const period = parseDuration(text.slice(slash + 1));
  if (value === undefined || value < 1 || period === undefined) {
    return undefined;
  }
  return { amount: value, period };
}
