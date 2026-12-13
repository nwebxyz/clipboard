import { useRef, useState } from 'react';
import type { NewItem } from '../../client/types.js';
import {
  pasteShortcut,
  readSystemClipboard,
} from '../../platform/systemClipboard.js';
import { useDraggedOver } from '../dragOver.js';
import { useEngine } from '../EngineContext.js';
import { Icon } from '../icons.js';
import { failureMessage } from '../messages.js';
import { newItemOf } from '../paste.js';
import { SecretDialog } from '../start/SecretDialog.js';
import type { SendOutcome } from '../start/SendDialog.js';
import { TextDialog } from '../start/TextDialog.js';

/*
 * A card's own drop zone (the mockup's `.drop.compact`): Add more on the
 * owner card, Send something back on a member's. Drops and pastes over the
 * card reach it through the page's handler (paste.ts, `data-drop-clipboard`
 * on the card); the zone can take focus, so ⌘V there pastes into it. Its
 * buttons add files, the system clipboard, a text or a secret.
 */

export interface AddItemsProps {
  clipboardId: string;
  title: string;
  /** The line under the title. */
  hint: string;
  /** The mockup's icon: plus for Add more, upload for Send something back. */
  icon: 'plus' | 'upload';
}

export function AddItems({ clipboardId, title, hint, icon }: AddItemsProps) {
  const engine = useEngine();
  const hover = useDraggedOver(clipboardId);
  const files = useRef<HTMLInputElement>(null);
  const [dialog, setDialog] = useState<'text' | 'secret' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);

  const add = (items: NewItem[]) => {
    setError(null);
    // What fails then shows on each item.
    engine.addItems(clipboardId, items).catch(() => {});
  };

  /** Text or Secret: what goes wrong shows in the pop-up. */
  const send = async (item: NewItem): Promise<SendOutcome> => {
    try {
      await engine.addItems(clipboardId, [item]);
      return { sent: true };
    } catch (err) {
      return {
        sent: false,
        error: failureMessage(err, "Couldn't add this. Try again."),
      };
    }
  };

  async function pasteSystemClipboard() {
    setError(null);
    setReading(true);
    let items: NewItem[];
    try {
      items = await readSystemClipboard();
    } catch {
      setError(
        `Couldn't read your clipboard. Press ${pasteShortcut()} instead.`,
      );
      return;
    } finally {
      setReading(false);
    }
    if (items.length === 0) setError('Your clipboard is empty.');
    else add(items);
  }

  return (
    <>
      <div
        className={hover ? 'drop compact hover' : 'drop compact'}
        tabIndex={0}
      >
        <span className="ic">
          <Icon name={icon} size={20} strokeWidth={2.2} stroke="var(--brand)" />
        </span>
        <div>
          <h3>{title}</h3>
          <p>{hint}</p>
        </div>
        <div className="quick">
          <button
            type="button"
            className="iconbtn"
            title="Files"
            onClick={() => files.current?.click()}
          >
            <Icon name="file" size={17} />
          </button>
          <button
            type="button"
            className="iconbtn"
            title="Paste clipboard"
            disabled={reading}
            onClick={() => void pasteSystemClipboard()}
          >
            <Icon name="clip" size={17} />
          </button>
          <button
            type="button"
            className="iconbtn"
            title="Text"
            onClick={() => setDialog('text')}
          >
            <Icon name="text" size={17} />
          </button>
          <button
            type="button"
            className="iconbtn"
            title="Secret"
            onClick={() => setDialog('secret')}
          >
            <Icon name="secret" size={17} />
          </button>
        </div>
        <input
          ref={files}
          type="file"
          multiple
          hidden
          aria-label="Add files"
          onChange={(e) => {
            const chosen = Array.from(e.target.files ?? []);
            // So choosing the same files again is a change too.
            e.target.value = '';
            if (chosen.length > 0) add(chosen.map(newItemOf));
          }}
        />
      </div>
      {error !== null && (
        <div className="note" role="alert" style={{ color: 'var(--warn)' }}>
          {error}
        </div>
      )}
      <TextDialog
        open={dialog === 'text'}
        onClose={() => setDialog(null)}
        onSend={(text) => send({ kind: 'text', text })}
      />
      <SecretDialog
        open={dialog === 'secret'}
        onClose={() => setDialog(null)}
        onSend={(text) => send({ kind: 'secret', text })}
      />
    </>
  );
}
