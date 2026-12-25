import { encryptedSizeOf } from '../../client/items/outgoing';
import { allTooLarge } from '../../client/starting';
import type { NewItem } from '../../client/types';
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
    const all = items.length === 2 ? 'Both' : `All ${items.length}`;
    return `${all} files are too big.`;
  }
  const name =
    'file' in first ? first.file.name || 'This file' : `This ${first.kind}`;
  const size = formatSize(
    'file' in first ? first.file.size : encryptedSizeOf(first),
  );
  // A little over the limit, both read the same.
  return size === formatSize(max)
    ? `${name} is just over ${size}.`
    : `${name} is ${size}.`;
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
  let rest = `Files can be up to ${most}.`;
  if (canLogIn) {
    rest = `Without a login, files can be up to ${most}.`;
  } else if (loginMax !== undefined) {
    rest = `Files can be up to ${most}, or ${formatSize(loginMax)} with a free login.`;
  }
  return (
    <div className="too-large" role="alert">
      <div>
        <b>{refused(items, max)}</b> {rest}
      </div>
      {canLogIn && (
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={busy}
          onClick={onLogIn}
        >
          {items.length > 1 ? 'Log in to send them' : 'Log in to send it'}
        </button>
      )}
    </div>
  );
}
