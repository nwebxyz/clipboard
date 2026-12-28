import { CLOSING_SOON, SECOND } from '@clipboard/config';
import type { Clipboard } from '@clipboard/proto-gen';
import {
  atLifetimeCap,
  extendTargetMs,
  lifetimeMs,
  remainingMs,
} from '@clipboard/protocol';
import { type ReactNode, useEffect, useState } from 'react';
import { t } from '../../i18n';
import { Rich } from '../../i18n/Rich';
import { formatClock, formatDuration } from '../format';
import { Icon } from '../icons';

/*
 * When a clipboard closes (docs/transfer-protocol.md, "When a clipboard
 * closes"): the countdown under its items, and the chip on its card. All of
 * it comes from the clipboard's own timestamps: the idle close, the maximum
 * one, and the idle TTL the owner tab had at CreateClipboard. At zero it
 * says "Closing" until the API's closed snapshot takes the card away: the
 * page never closes a clipboard by itself.
 */

/** How the countdown stands. */
export interface Timing {
  /** Until it closes, never below zero. */
  remaining: number;
  /** The idle close has reached the maximum lifetime: Extend adds nothing. */
  atCap: boolean;
  /** Less than CLOSING_SOON left. */
  soon: boolean;
  /** How long a clipboard lives at most (`max_expires_at − created_at`). */
  lifetime: number;
  /** How long it would have left after Extend, when the idle TTL is known. */
  extendTo?: number;
}

/**
 * Now, once a second, and at once when `of` changes: a snapshot that just
 * moved the close (activity, Extend) would otherwise count from a clock up
 * to a second old, and show more than the clipboard has.
 */
function useNow(of: unknown): number {
  const [now, setNow] = useState(() => Date.now());
  const [seen, setSeen] = useState(of);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), SECOND);
    return () => clearInterval(timer);
  }, []);
  if (seen !== of) {
    const fresh = Date.now();
    setSeen(of);
    setNow(fresh);
    return fresh;
  }
  return now;
}

/** Its timing now, or undefined for a snapshot without its timestamps. */
function timingOf(
  c: Clipboard,
  now: number,
  idleTtlMs?: number,
): Timing | undefined {
  if (!c.idleExpiresAt || !c.maxExpiresAt || !c.createdAt) {
    return undefined;
  }
  const remaining = remainingMs(now, c);
  const timing: Timing = {
    remaining,
    atCap: atLifetimeCap(c),
    soon: remaining < CLOSING_SOON,
    lifetime: lifetimeMs(c),
  };
  if (idleTtlMs !== undefined) {
    timing.extendTo = extendTargetMs(now, idleTtlMs, c) - now;
  }
  return timing;
}

/** The clipboard's timing, kept up to date. */
export function useTiming(c: Clipboard, idleTtlMs?: number) {
  return timingOf(c, useNow(c), idleTtlMs);
}

/** The card's chip: Open, Closing soon, or Closing. */
export function CountdownChip({ clipboard }: { clipboard: Clipboard }) {
  const timing = useTiming(clipboard);
  if (timing !== undefined && (timing.atCap || timing.remaining === 0)) {
    return <span className="chip grey">{t('card.closing')}</span>;
  }
  if (timing?.soon) {
    return <span className="chip warn">{t('card.closingSoon')}</span>;
  }
  return <span className="chip">{t('card.open')}</span>;
}

export interface CountdownProps {
  clipboard: Clipboard;
  /** The owner's idle TTL, for where Extend takes it. */
  idleTtlMs?: number;
  /** Extend, for the owner. Without it there's no button. */
  onExtend?: () => void;
  extending?: boolean;
  /** Said after "if idle", such as " · Papaya can extend it" (not at the cap). */
  suffix?: ReactNode;
  /** A line under it, until it closes. */
  note?: string;
}

export function Countdown({
  clipboard,
  idleTtlMs,
  onExtend,
  extending = false,
  suffix,
  note,
}: CountdownProps) {
  const timing = useTiming(clipboard, idleTtlMs);
  if (timing === undefined) {
    return null;
  }
  const urgent = timing.soon || timing.remaining === 0;
  const tone = timing.atCap ? 'timer hard' : urgent ? 'timer warn' : 'timer';
  const extendTo =
    timing.extendTo === undefined
      ? undefined
      : t('countdown.extendTo', { time: formatClock(timing.extendTo) });

  let button: ReactNode = null;
  if (onExtend !== undefined && timing.atCap) {
    button = (
      <button
        type="button"
        className="btn btn-text btn-sm"
        disabled
        title={t('countdown.atMaximum')}
      >
        {t('action.extend')}
      </button>
    );
  } else if (onExtend !== undefined) {
    button = (
      <button
        type="button"
        className={urgent ? 'btn btn-primary btn-sm' : 'btn btn-text btn-sm'}
        title={urgent ? undefined : extendTo}
        disabled={extending}
        onClick={onExtend}
      >
        {(urgent ? extendTo : undefined) ?? t('action.extend')}
      </button>
    );
  }

  return (
    <div className={tone}>
      <Icon
        name="clock"
        size={18}
        stroke={tone === 'timer warn' ? 'var(--warn)' : 'var(--muted)'}
      />
      <div className="t">
        {timing.remaining === 0 ? (
          <b>{t('card.closing')}</b>
        ) : (
          <>
            <Rich
              text={
                timing.atCap ? 'countdown.closesIn' : 'countdown.closesInIfIdle'
              }
              names={{ time: <b>{formatClock(timing.remaining)}</b> }}
            />
            {!timing.atCap && suffix}
          </>
        )}
        {timing.atCap && (
          <>
            <br />
            <span style={{ fontSize: 12 }}>
              {t('countdown.lastUpTo', {
                duration: formatDuration(timing.lifetime),
              })}
            </span>
          </>
        )}
        {note !== undefined && timing.remaining > 0 && (
          <div className="keep">{note}</div>
        )}
      </div>
      {button}
    </div>
  );
}
