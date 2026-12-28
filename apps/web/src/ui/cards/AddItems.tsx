import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import {
  type CSSProperties,
  type ReactNode,
  useId,
  useRef,
  useState,
} from 'react';
import type { NewItem } from '../../client/types';
import { t } from '../../i18n';
import { readSystemClipboard } from '../../platform/systemClipboard';
import {
  explainAdd,
  useAddRefused,
  useAddToClipboard,
  useDraggedOver,
  useSetAddRefused,
} from '../dropZones';
import { useEngine, useEngineState } from '../EngineContext';
import { formatSize } from '../format';
import { Icon, type IconName } from '../icons';
import { CLIPBOARD_EMPTY_MESSAGE, readFailedMessage } from '../messages';
import { useNarrow } from '../narrow';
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
 * other buttons, so it can't be one itself); a click anywhere on the icon,
 * the title or the line under it chooses files too. Its buttons add files,
 * the system clipboard, a text or a secret. On a phone there's no room for
 * them: a tap anywhere on the zone, or its title's button, opens a menu of
 * the same four instead. An add refused before any item exists, or
 * a system clipboard that couldn't be read, says why here (the newest of
 * them, until something is added); what fails later shows on each item.
 */

export interface AddItemsProps {
  clipboardId: string;
  title: string;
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

export function AddItems({ clipboardId, title, icon }: AddItemsProps) {
  const engine = useEngine();
  const hover = useDraggedOver(clipboardId);
  const addTo = useAddToClipboard();
  const refused = useAddRefused(clipboardId);
  const setRefused = useSetAddRefused();
  const titleId = useId();
  const hintId = useId();
  const menuId = useId();
  const narrow = useNarrow();
  const max = useEngineState((s) => s.limits?.maxItemSize);
  const zone = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const files = useRef<HTMLInputElement>(null);
  const [dialog, setDialog] = useState<'text' | 'secret' | null>(null);
  const [reading, setReading] = useState(false);

  // The API's limit, once the stream has brought it. A phone has nothing to
  // drop, and less room.
  let hint: ReactNode = t('item.dropHere');
  if (max !== undefined) {
    const size = formatSize(max);
    hint = narrow ? (
      t('item.upToPerFile', { size })
    ) : (
      // Out of room, it breaks before the size, not inside it.
      <>
        {hint} ·{' '}
        <span style={{ whiteSpace: 'nowrap' }}>
          {t('item.upToPerFileInline', { size })}
        </span>
      </>
    );
  }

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
      setRefused(clipboardId, readFailedMessage());
      return;
    } finally {
      setReading(false);
    }
    if (items.length === 0) {
      setRefused(clipboardId, CLIPBOARD_EMPTY_MESSAGE);
    } else {
      add(items);
    }
  }

  /** What it takes, as the zone's buttons and, on a phone, as its menu. */
  const kinds: {
    icon: IconName;
    title: string;
    /** In the menu, when it isn't the title. */
    item?: string;
    disabled?: boolean;
    choose(): void;
  }[] = [
    {
      icon: 'file',
      title: t('item.files'),
      item: t('action.chooseFiles'),
      choose: chooseFiles,
    },
    {
      icon: 'clip',
      title: t('action.pasteClipboard'),
      disabled: reading,
      choose: () => void pasteSystemClipboard(),
    },
    { icon: 'text', title: t('start.text'), choose: () => setDialog('text') },
    {
      icon: 'secret',
      title: t('start.secret'),
      choose: () => setDialog('secret'),
    },
  ];

  return (
    <>
      <div
        ref={zone}
        className={[
          'drop compact',
          ...(narrow ? ['pick'] : []),
          ...(hover ? ['hover'] : []),
        ].join(' ')}
        onClick={narrow ? () => setMenuOpen(true) : undefined}
      >
        {/* The button's click (a press of Enter or Space too) comes up here,
            and on a phone to the zone. */}
        <div className="pick" onClick={narrow ? undefined : chooseFiles}>
          <span className="ic">
            <Icon
              name={icon}
              size={20}
              strokeWidth={2.2}
              stroke="var(--brand)"
            />
          </span>
          <div>
            <h3>
              <button
                type="button"
                id={titleId}
                aria-describedby={hintId}
                style={TITLE}
                {...(narrow && {
                  'aria-haspopup': 'menu' as const,
                  'aria-expanded': menuOpen,
                  'aria-controls': menuOpen ? menuId : undefined,
                })}
              >
                {title}
              </button>
            </h3>
            <p id={hintId}>{hint}</p>
          </div>
        </div>
        {narrow ? (
          <Icon name="chev" size={16} strokeWidth={2.2} className="chev" />
        ) : (
          <div className="quick">
            {kinds.map((kind) => (
              <button
                key={kind.icon}
                type="button"
                className="iconbtn"
                title={kind.title}
                disabled={kind.disabled}
                onClick={kind.choose}
              >
                <Icon name={kind.icon} size={17} />
              </button>
            ))}
          </div>
        )}
      </div>
      <Menu
        id={menuId}
        className="add-menu"
        anchorEl={() => zone.current!}
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        slotProps={{
          list: { 'aria-labelledby': titleId },
          // As wide as the zone.
          paper: { style: { width: zone.current?.offsetWidth } },
        }}
      >
        {kinds.map((kind) => (
          <MenuItem
            key={kind.icon}
            disabled={kind.disabled}
            onClick={() => {
              setMenuOpen(false);
              kind.choose();
            }}
          >
            <Icon name={kind.icon} size={18} />
            {kind.item ?? kind.title}
          </MenuItem>
        ))}
      </Menu>
      <input
        ref={files}
        type="file"
        multiple
        hidden
        aria-label={t('item.addFiles')}
        onChange={(e) => {
          const chosen = Array.from(e.target.files ?? []);
          // So choosing the same files again is a change too.
          e.target.value = '';
          if (chosen.length > 0) {
            add(chosen.map(newItemOf));
          }
        }}
      />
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
