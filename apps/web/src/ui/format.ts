import { GiB, HOUR, KiB, MiB, MINUTE, SECOND } from '@clipboard/config';
import { currentLanguage, t } from '../i18n';

/*
 * Sizes, times and durations as the page shows them, in its language. Sizes count in powers
 * of 1024 and read KB, MB and GB, as the docs and the limits do ("Files over
 * 10 MB need an account" for 10 MiB).
 */

const SIZE_UNITS = [
  { unit: GiB, text: 'format.gigabytes' },
  { unit: MiB, text: 'format.megabytes' },
  { unit: KiB, text: 'format.kilobytes' },
] as const;

/**
 * `2.1 MB`, `148 MB`, `12 KB`: one decimal under 10 (none when it's .0),
 * whole numbers from 10 up. In French, `2,1 Mo`.
 */
export function formatSize(bytes: number | bigint): string {
  const n = Number(bytes);
  for (const { unit, text } of SIZE_UNITS) {
    if (n >= unit) {
      return t(text, { value: round(n / unit) });
    }
  }
  return t('format.bytes', { value: n });
}

function round(value: number): string {
  return new Intl.NumberFormat(currentLanguage(), {
    maximumFractionDigits: value >= 10 ? 0 : 1,
    useGrouping: false,
  }).format(value);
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

/** A length of time in words: `24 hours`, `1 hour`, `90 minutes`. */
export function formatDuration(ms: number): string {
  if (ms >= HOUR && ms % HOUR === 0) {
    return t('format.hours', { count: ms / HOUR });
  }
  if (ms >= MINUTE) {
    return t('format.minutes', { count: Math.round(ms / MINUTE) });
  }
  return t('format.seconds', { count: Math.round(ms / SECOND) });
}

/** A time of day on the 24-hour clock: `10:44`. */
export function formatTime(ms: number): string {
  return new Intl.DateTimeFormat(currentLanguage(), {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(ms);
}

/** A calendar day, for "3 days ago": a unit, not a limit. */
const DAY = 24 * HOUR;

/**
 * How long ago, as "Last seen …" says it: `just now`, `5 min ago`,
 * `2 h ago`, `3 days ago`; whole units, rounded down.
 */
export function formatAgo(ms: number): string {
  if (ms < MINUTE) {
    return t('format.justNow');
  }
  if (ms < HOUR) {
    return t('format.minutesAgo', { value: Math.floor(ms / MINUTE) });
  }
  if (ms < DAY) {
    return t('format.hoursAgo', { value: Math.floor(ms / HOUR) });
  }
  return t('format.daysAgo', { count: Math.floor(ms / DAY) });
}
