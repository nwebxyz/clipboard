import type { Ref } from 'react';
import { t } from '../../i18n';
import { Icon } from '../icons';

/*
 * The start area while this tab is in a clipboard (StartArea.tsx): Send and
 * Receive in place of the drop zone and the code field, so the clipboard is
 * near the top of the page. Each opens its box under them, one at a time.
 */

/** The box that's open under the buttons. */
export type StartBox = 'send' | 'receive';

export interface StartActionsProps {
  open: StartBox | null;
  /** The ID of the open box, for the button that opened it. */
  boxId: string;
  /** A drag over the page would start a clipboard now: Send lights up. */
  dragOver: boolean;
  onToggle(box: StartBox): void;
  sendRef: Ref<HTMLButtonElement>;
  receiveRef: Ref<HTMLButtonElement>;
}

export function StartActions({
  open,
  boxId,
  dragOver,
  onToggle,
  sendRef,
  receiveRef,
}: StartActionsProps) {
  return (
    <div className="start-actions">
      <button
        ref={sendRef}
        type="button"
        className={dragOver ? 'btn btn-primary hover' : 'btn btn-primary'}
        aria-expanded={open === 'send'}
        aria-controls={open === 'send' ? boxId : undefined}
        onClick={() => onToggle('send')}
      >
        <Icon name="upload" size={18} strokeWidth={2.2} />
        {t('action.send')}
      </button>
      <button
        ref={receiveRef}
        type="button"
        className="btn btn-outline"
        aria-expanded={open === 'receive'}
        aria-controls={open === 'receive' ? boxId : undefined}
        onClick={() => onToggle('receive')}
      >
        <Icon name="download" size={18} strokeWidth={2.2} />
        {t('receive.title')}
      </button>
    </div>
  );
}

/** The top of an open box: its title, and Close. */
export function BoxHead({
  title,
  onClose,
}: {
  title: string;
  onClose(): void;
}) {
  return (
    <div className="sec-head">
      <h2 className="sec">{title}</h2>
      <button type="button" className="btn btn-text btn-sm" onClick={onClose}>
        {t('action.close')}
      </button>
    </div>
  );
}
