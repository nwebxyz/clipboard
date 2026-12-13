import { useId, useRef, useState } from 'react';
import type { NewItem } from '../../client/types.js';
import {
  pasteShortcut,
  readSystemClipboard,
} from '../../platform/systemClipboard.js';
import {
  explainAdd,
  useAddRefused,
  useAddToClipboard,
  useDraggedOver,
} from '../dropZones.js';
import { useEngine } from '../EngineContext.js';
import { Icon } from '../icons.js';
import { newItemOf } from '../paste.js';
import { SecretDialog } from '../start/SecretDialog.js';
import type { SendOutcome } from '../start/SendDialog.js';
import { TextDialog } from '../start/TextDialog.js';

/*
 * A card's own drop zone (the mockup's `.drop.compact`): Add more on the
 * owner card, Send something back on a member's. Drops and pastes over the
 * card reach it through the page's handler (paste.ts, `data-drop-clipboard`
 * on the card). Its title is a button that chooses files and can take
 * focus, so ⌘V there pastes into it (the zone holds the other buttons, so
 * it can't be one itself). Its buttons add files, the system clipboard, a
 * text or a secret. An add refused before any item exists says why here;
 * what fails later shows on each item.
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
  const addTo = useAddToClipboard();
  const refused = useAddRefused(clipboardId);
  const titleId = useId();
  const hintId = useId();
  const files = useRef<HTMLInputElement>(null);
  const [dialog, setDialog] = useState<'text' | 'secret' | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);

  const add = (items: NewItem[]) => {
    setReadError(null);
    addTo(clipboardId, items);
  };
  const chooseFiles = () => files.current?.click();

  /** Text or Secret: what goes wrong shows in the pop-up. */
  const send = async (item: NewItem): Promise<SendOutcome> => {
    try {
      await engine.addItems(clipboardId, [item]);
      return { sent: true };
    } catch (err) {
      return { sent: false, error: explainAdd(err) };
    }
  };

  async function pasteSystemClipboard() {
    setReadError(null);
    setReading(true);
    let items: NewItem[];
    try {
      items = await readSystemClipboard();
    } catch {
      setReadError(
        `Couldn't read your clipboard. Press ${pasteShortcut()} instead.`,
      );
      return;
    } finally {
      setReading(false);
    }
    if (items.length === 0) setReadError('Your clipboard is empty.');
    else add(items);
  }

  return (
    <>
      <div className={hover ? 'drop compact hover' : 'drop compact'}>
        <span className="ic">
          <Icon name={icon} size={20} strokeWidth={2.2} stroke="var(--brand)" />
        </span>
        <div
          role="button"
          tabIndex={0}
          aria-labelledby={titleId}
          aria-describedby={hintId}
          onClick={chooseFiles}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              chooseFiles();
            }
          }}
        >
          <h3 id={titleId}>{title}</h3>
          <p id={hintId}>{hint}</p>
        </div>
        <div className="quick">
          <button
            type="button"
            className="iconbtn"
            title="Files"
            onClick={chooseFiles}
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
      {(readError ?? refused) !== null && (
        <div className="note" role="alert" style={{ color: 'var(--warn)' }}>
          {readError ?? refused}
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
