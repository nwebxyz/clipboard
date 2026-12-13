import type { ClipboardState } from '../../client/types.js';
import { formatTime } from '../format.js';
import { Icon } from '../icons.js';
import { linesOf } from './activityLines.js';

/*
 * A card's Activity (the mockup's `details.activity`), folded: the
 * clipboard's log, newest first. It's kept in this tab only and goes when
 * the clipboard closes.
 */

export function ActivityLog({ state }: { state: ClipboardState }) {
  const owner = state.role === 'owner';
  return (
    <details className="activity">
      <summary className="sec-head">
        <div>
          <h3 className="sec" style={{ fontSize: 15 }}>
            Activity
          </h3>
          <p className="sub">
            {owner
              ? 'Kept on this device only. Cleared when the clipboard closes.'
              : 'Only what involves you. Kept on this device, cleared when the clipboard closes.'}
          </p>
        </div>
        <Icon name="chev" size={16} strokeWidth={2.2} className="chev" />
      </summary>
      <ul className="log">
        {linesOf(state).map((line) => (
          <li key={line.key}>
            <time dateTime={new Date(line.atMs).toISOString()}>
              {formatTime(line.atMs)}
            </time>
            <span>{line.text}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
