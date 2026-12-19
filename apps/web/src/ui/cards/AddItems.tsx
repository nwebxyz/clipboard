import { type CSSProperties, useId, useRef, useState } from 'react';
import type { NewItem } from '../../client/types';
import {
  pasteShortcut,
  readSystemClipboard,
} from '../../platform/systemClipboard';
import {
  explainAdd,
  useAddRefused,
  useAddToClipboard,
  useDraggedOver,
  useSetAddRefused,
} from '../dropZones';
import { useEngine } from '../EngineContext';
import { Icon } from '../icons';
import { newItemOf } from '../paste';
import { SecretDialog } from '../start/SecretDialog';
import type { SendOutcome } from '../start/SendDialog';
import { TextDialog } from '../start/TextDialog';

/*
 * A card's own drop zone (the mockup's `.drop.compact`): Add more on the
 * owner card, Send something back on a member's. Drops and pastes over the
 * card reach it through the page's handler (paste.ts, `data-drop-clipboard`
 * on the card). Its title is a heading with a button in it that chooses
 * files and can take focus, so ⌘V there pastes into it (the zone holds the
 * other buttons, so it can't be one itself); a click anywhere on the title
 * or the line under it chooses files too. Its buttons add files, the system
 * clipboard, a text or a secret. An add refused before any item exists, or
 * a system clipboard that couldn't be read, says why here (the newest of
 * them, until something is added); what fails later shows on each item.
 */

export interface AddItemsProps {
  clipboardId: string;
  title: string;
  /** The line under the title. */
  hint: string;
  /** The mockup's icon: plus for Add more, upload for Send something back. */
  icon: 'plus' | 'upload';
}

/** The title's button looks like the heading it's in. */
const TITLE: CSSProperties = {
  font: 'inherit',
  color: 'inherit',
  background: 'none',
  border: 0,
  padding: 0,
  textAlign: 'inherit',
};

export function AddItems({ clipboardId, title, hint, icon }: AddItemsProps) {
  const engine = useEngine();
  const hover = useDraggedOver(clipboardId);
  const addTo = useAddToClipboard();
  const refused = useAddRefused(clipboardId);
  const setRefused = useSetAddRefused();
  const hintId = useId();
  const files = useRef<HTMLInputElement>(null);
  const [dialog, setDialog] = useState<'text' | 'secret' | null>(null);
  const [reading, setReading] = useState(false);

  const add = (items: NewItem[]) => addTo(clipboardId, items);
  const chooseFiles = () => files.current?.click();

  /** Text or Secret: what goes wrong shows in the pop-up. */
  const send = async (item: NewItem): Promise<SendOutcome> => {
    try {
      await engine.addItems(clipboardId, [item]);
    } catch (err) {
      return { sent: false, error: explainAdd(err) };
    }
    setRefused(clipboardId, null);
    return { sent: true };
  };

  async function pasteSystemClipboard() {
    setReading(true);
    let items: NewItem[];
    try {
      items = await readSystemClipboard();
    } catch {
      const shortcut = pasteShortcut();
      setRefused(
        clipboardId,
        `Couldn't read your clipboard. Press ${shortcut} instead.`,
      );
      return;
    } finally {
      setReading(false);
    }
    if (items.length === 0) {
      setRefused(clipboardId, 'Your clipboard is empty.');
    } else {
      add(items);
    }
  }

  return (
    <>
      <div className={hover ? 'drop compact hover' : 'drop compact'}>
        <span className="ic">
          <Icon name={icon} size={20} strokeWidth={2.2} stroke="var(--brand)" />
        </span>
        {/* The button's click (a press of Enter or Space too) comes up here. */}
        <div onClick={chooseFiles}>
          <h3>
            <button type="button" aria-describedby={hintId} style={TITLE}>
              {title}
            </button>
          </h3>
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
            if (chosen.length > 0) {
              add(chosen.map(newItemOf));
            }
          }}
        />
      </div>
      {refused !== null && (
        <div className="note" role="alert" style={{ color: 'var(--warn)' }}>
          {refused}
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
