import type { Engine } from '../../client/types.js';
import { useAction } from './useAction.js';

/*
 * The buttons at the foot of a card (the mockup's `.session-actions`):
 * Leave clipboard, Close clipboard, Dismiss. One call at a time, and what
 * went wrong says so next to them; the buttons stay usable.
 */

export interface CardButton {
  label: string;
  /** Red for what ends the clipboard for this device, else a text button. */
  danger?: boolean;
  work(engine: Engine): Promise<unknown>;
  /** What to say when it fails (the busy message when rate limited). */
  failed: string;
}

export function SessionActions({ buttons }: { buttons: CardButton[] }) {
  const action = useAction();
  return (
    <div className="session-actions">
      {action.error !== null && (
        <span role="alert" className="sub" style={{ color: 'var(--warn)' }}>
          {action.error}
        </span>
      )}
      {buttons.map((b) => (
        <button
          key={b.label}
          type="button"
          className={b.danger ? 'btn btn-danger btn-sm' : 'btn btn-text btn-sm'}
          disabled={action.busy}
          onClick={() => action.run(b.work, b.failed)}
        >
          {b.label}
        </button>
      ))}
    </div>
  );
}

/** Close clipboard: the owner tab, or any device logged in as its owner user. */
export const closeButton = (id: string): CardButton => ({
  label: 'Close clipboard',
  danger: true,
  work: (engine) => engine.close(id),
  failed: "Couldn't close this clipboard. Try again.",
});

/** Dismiss: a join that's over leaves the page (`cancelJoin` drops its card). */
export const dismissButton = (id: string): CardButton => ({
  label: 'Dismiss',
  work: (engine) => engine.cancelJoin(id),
  failed: "Couldn't dismiss this. Try again.",
});
