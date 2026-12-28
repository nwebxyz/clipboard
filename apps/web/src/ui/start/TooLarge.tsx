import { encryptedSizeOf } from '../../client/items/outgoing';
import { allTooLarge } from '../../client/starting';
import type { NewItem } from '../../client/types';
import { t } from '../../i18n';
import { Rich } from '../../i18n/Rich';
import { useEngineState } from '../EngineContext';
import { formatSize } from '../format';
import { loginSends, sizeLimitsOf } from '../sizeLimits';

/*
 * A start refused because everything in it is too large (`StartError`): which
 * file and how large, what may be sent, and Log in when that would send it.
 * It goes once the limits let the items through, after a login elsewhere on
 * the page, say.
 */

/** What was refused: "holiday-video.mp4 is 11 MB." */
function refused(items: readonly NewItem[], max: bigint): string {
  const [first] = items;
  if (first === undefined || items.length > 1) {
    return items.length === 2
      ? t('tooLarge.both')
      : t('tooLarge.all', { count: items.length });
  }
  const name = 'file' in first ? first.file.name : '';
  const kind = name !== '' ? 'name' : 'file' in first ? 'file' : first.kind;
  const size = formatSize(
    'file' in first ? first.file.size : encryptedSizeOf(first),
  );
  // A little over the limit, both read the same.
  return size === formatSize(max)
    ? t(`tooLarge.justOver_${kind}`, { name, size })
    : t(`tooLarge.is_${kind}`, { name, size });
}

export interface TooLargeProps {
  items: readonly NewItem[];
  /** Logs in, then sends them. */
  onLogIn(): void;
  /** The login went through, and they're about to go. */
  busy: boolean;
}

export function TooLarge({ items, onLogIn, busy }: TooLargeProps) {
  const limits = useEngineState((s) => s.limits);
  const max = useEngineState((s) => sizeLimitsOf(s).max);
  const loginMax = useEngineState((s) => sizeLimitsOf(s).loginMax);
  if (max === undefined || (!busy && !allTooLarge(items, limits))) {
    return null;
  }
  const most = formatSize(max);
  const canLogIn = busy || loginSends(items, { max, loginMax });
  let rest = t('tooLarge.limit', { size: most });
  if (canLogIn) {
    rest = t('tooLarge.limitWithoutLogin', { size: most });
  } else if (loginMax !== undefined) {
    rest = t('tooLarge.limitOrLogin', {
      size: most,
      loginSize: formatSize(loginMax),
    });
  }
  return (
    <div className="too-large" role="alert">
      <div>
        <Rich
          text="sentencesWithParts"
          names={{ first: <b>{refused(items, max)}</b>, second: rest }}
        />
      </div>
      {canLogIn && (
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={busy}
          onClick={onLogIn}
        >
          {items.length > 1
            ? t('tooLarge.logInToSendThem')
            : t('tooLarge.logInToSendIt')}
        </button>
      )}
    </div>
  );
}
