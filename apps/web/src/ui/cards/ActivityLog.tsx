import type { ClipboardState } from '../../client/types';
import { t } from '../../i18n';
import { formatTime } from '../format';
import { Icon } from '../icons';
import { linesOf } from './activityLines';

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
            {t('log.title')}
          </h3>
          <p className="sub">
            {owner ? t('log.ownerNote') : t('log.memberNote')}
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
