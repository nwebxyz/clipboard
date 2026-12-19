import { GiB, HOUR, KiB, MiB, MINUTE, SECOND } from '@clipboard/config';

/*
 * Sizes, times and durations as the page shows them. Sizes count in powers
 * of 1024 and read KB, MB and GB, as the docs and the limits do ("Files over
 * 10 MB need an account" for 10 MiB).
 */

const SIZE_UNITS = [
  { unit: GiB, name: 'GB' },
  { unit: MiB, name: 'MB' },
  { unit: KiB, name: 'KB' },
] as const;

/**
 * `2.1 MB`, `148 MB`, `12 KB`: one decimal under 10 (none when it's .0),
 * whole numbers from 10 up.
 */
export function formatSize(bytes: number | bigint): string {
  const n = Number(bytes);
  for (const { unit, name } of SIZE_UNITS) {
    if (n >= unit) {
      return `${round(n / unit)} ${name}`;
    }
  }
  return `${n} B`;
}

function round(value: number): string {
  if (value >= 10) {
    return String(Math.round(value));
  }
  const tenths = Math.round(value * 10) / 10;
  return String(tenths);
}

/** A countdown: `9:12`, or `1:05:09` past an hour; whole seconds, rounded up. */
export function formatClock(ms: number): string {
  const total = Math.ceil(Math.max(0, ms) / SECOND);
  const perMinute = MINUTE / SECOND;
  const perHour = HOUR / SECOND;
  const h = Math.floor(total / perHour);
  const m = Math.floor((total % perHour) / perMinute);
  const s = total % perMinute;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** A count in words: `1 item`, `3 items`. */
export const plural = (n: number, word: string) =>
  `${n} ${word}${n === 1 ? '' : 's'}`;

/** A length of time in words: `24 hours`, `1 hour`, `90 minutes`. */
export function formatDuration(ms: number): string {
  if (ms >= HOUR && ms % HOUR === 0) {
    return plural(ms / HOUR, 'hour');
  }
  if (ms >= MINUTE) {
    return plural(Math.round(ms / MINUTE), 'minute');
  }
  return plural(Math.round(ms / SECOND), 'second');
}

const TIME = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** A time of day on the 24-hour clock: `10:44`. */
export function formatTime(ms: number): string {
  return TIME.format(ms);
}

/** A calendar day, for "3 days ago": a unit, not a limit. */
const DAY = 24 * HOUR;

/**
 * How long ago, as "Last seen …" says it: `just now`, `5 min ago`,
 * `2 h ago`, `3 days ago`; whole units, rounded down.
 */
export function formatAgo(ms: number): string {
  if (ms < MINUTE) {
    return 'just now';
  }
  if (ms < HOUR) {
    return `${Math.floor(ms / MINUTE)} min ago`;
  }
  if (ms < DAY) {
    return `${Math.floor(ms / HOUR)} h ago`;
  }
  return `${plural(Math.floor(ms / DAY), 'day')} ago`;
}
