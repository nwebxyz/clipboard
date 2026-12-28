import {
  AccessError_Reason,
  ClipboardError_Reason,
  ClipboardErrorSchema,
} from '@clipboard/proto-gen';
import { ConnectError } from '@connectrpc/connect';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { accessReasonOf } from '../../client/access';
import { clipboardsIn } from '../../client/clipboardsIn';
import { encryptedSizeOf } from '../../client/items/outgoing';
import { allTooLarge } from '../../client/starting';
import {
  type Engine,
  type EngineState,
  type NewItem,
  StartError,
} from '../../client/types';
import {
  hasPasteShortcut,
  pasteShortcut,
  readSystemClipboard,
} from '../../platform/systemClipboard';
import { t } from '../../i18n';
import { type Message, messageOf } from '../../i18n/message';
import { useLogIn } from '../dialogs/LoginDialog';
import { useOneClipboard } from '../dialogs/OneClipboardProvider';
import { useAddToClipboard, useShowDragOver } from '../dropZones';
import { useEngine, useEngineState } from '../EngineContext';
import { Icon } from '../icons';
import {
  BLOCKED_MESSAGE,
  CLIPBOARD_EMPTY_MESSAGE,
  clipboardLimitMessage,
  CREATE_DISABLED_MESSAGE,
  failureMessage,
  readFailedMessage,
  tooLargeMessage,
} from '../messages';
import { newItemOf, usePasteAndDrop } from '../paste';
import { CreationDisabled } from './CreationDisabled';
import { Receive, useReceive } from './Receive';
import { SecretDialog } from './SecretDialog';
import type { SendOutcome } from './SendDialog';
import { SizeLimit } from './SizeLimit';
import { BoxHead, StartActions, type StartBox } from './StartActions';
import { TextDialog } from './TextDialog';
import { TooLarge } from './TooLarge';

/*
 * The start area (apps/web/CLAUDE.md): a drop zone that always starts a new
 * clipboard (drop, ⌘V / Ctrl+V, Choose files or the icon, Paste clipboard,
 * Text, Secret), and Receive. It also routes every paste and drop on the page
 * (paste.ts): over a card that takes items, to that clipboard.
 *
 * While this tab is in a clipboard (`clipboardsIn`), both give way to two
 * buttons, Send and Receive (StartActions.tsx), which open them as boxes,
 * one at a time. A box closes by itself once a start or a join goes out, and
 * opens by itself when it has a failure to show. Pastes and drops work the
 * same with no box open.
 */

function isClipboardLimit(err: unknown): boolean {
  return (
    err instanceof ConnectError &&
    err.findDetails(ClipboardErrorSchema)[0]?.reason ===
      ClipboardError_Reason.CLIPBOARD_LIMIT
  );
}

/** Why a start failed, in words (docs/clipboards.md, "Errors the client acts on"). */
function startFailure(err: unknown, s: EngineState): Message {
  if (accessReasonOf(err) === AccessError_Reason.LOGIN_REQUIRED) {
    return CREATE_DISABLED_MESSAGE;
  }
  if (isClipboardLimit(err)) {
    return clipboardLimitMessage(s);
  }
  return failureMessage(err, messageOf('failed.start'));
}

/** Everything in the start is over the limit: no clipboard was made. */
const TOO_LARGE = { sent: false, tooLarge: true } as const;

/**
 * The limits a login brings, on the stream it reopens: resolves once they
 * aren't `before` any more, for someone logged in.
 */
function limitsAfterLogin(
  engine: Engine,
  before: EngineState['limits'],
): Promise<void> {
  return new Promise((resolve) => {
    const settle = () => {
      const s = engine.getState();
      if (s.user !== null && s.limits !== before) {
        unsubscribe();
        resolve();
      }
    };
    const unsubscribe = engine.subscribe(settle);
    settle();
  });
}

const neverChanges = () => () => {};

/**
 * The paste shortcut, or undefined on a device with no keyboard to press it
 * on, and in HTML a build writes: any device may get it.
 */
function usePasteShortcut(): string | undefined {
  return useSyncExternalStore(
    neverChanges,
    () => (hasPasteShortcut() ? pasteShortcut() : undefined),
    () => undefined,
  );
}

export function StartArea() {
  const shortcut = usePasteShortcut();
  const engine = useEngine();
  const logIn = useLogIn();
  const withRoom = useOneClipboard();
  const blocked = useEngineState((s) => s.blocked);
  const createDisabled = useEngineState((s) => s.createDisabled);
  const [error, setError] = useState<Message | null>(null);
  /** Refused as too large, for the notice that offers a login for them. */
  const [tooLarge, setTooLarge] = useState<NewItem[] | null>(null);
  const [resending, setResending] = useState(false);
  const [dialog, setDialog] = useState<'text' | 'secret' | null>(null);
  const files = useRef<HTMLInputElement>(null);
  // One start at a time: another paste, drop or button meanwhile does
  // nothing, so a held ⌘V or a double click starts one clipboard.
  const running = useRef(false);
  const [starting, setStarting] = useState(false);
  // Paste clipboard reads once at a time, outside the start: a permission
  // prompt left open mustn't hold back ⌘V.
  const reading = useRef(false);
  const [busyReading, setBusyReading] = useState(false);

  // The two buttons show while this tab is in a clipboard. They come and go
  // only with no start or join on its way: until its call returns, the
  // clipboards may still change (one closed to start the next), and the page
  // would jump twice.
  const active = useEngineState((s) => clipboardsIn(s.clipboards).length > 0);
  const {
    value: code,
    joining,
    open: receiveOpen,
    setOpen: setReceiveOpen,
  } = useReceive();
  const [compact, setCompact] = useState(active);
  const [sendOpen, setSendOpen] = useState(false);
  if (compact !== active && !starting && !joining) {
    setCompact(active);
    setSendOpen(false);
  }
  // With the whole start area showing, only a code in the field is a reason
  // for Receive to be open once the buttons show.
  useEffect(() => {
    if (!compact && code === '') {
      setReceiveOpen(false);
    }
  }, [compact, code, setReceiveOpen]);
  const boxId = useId();
  const sendButton = useRef<HTMLButtonElement>(null);
  const receiveButton = useRef<HTMLButtonElement>(null);

  /** Opens one box and closes the other, or closes both. */
  const showBox = useCallback(
    (box: StartBox | null) => {
      setSendOpen(box === 'send');
      setReceiveOpen(box === 'receive');
    },
    [setReceiveOpen],
  );

  /** What went wrong, under the drop zone: its box opens to show it. */
  const fail = useCallback(
    (why: Message) => {
      setError(why);
      showBox('send');
    },
    [showBox],
  );

  /** Runs `work` unless a start is running; `undefined` when one was. */
  const once = useCallback(async <T,>(work: () => Promise<T>) => {
    if (running.current) {
      return undefined;
    }
    running.current = true;
    setStarting(true);
    try {
      return await work();
    } finally {
      running.current = false;
      setStarting(false);
    }
  }, []);

  /** Starts a clipboard with `items`, once the one-clipboard pop-up lets it. */
  const start = useCallback(
    async (items: NewItem[]): Promise<SendOutcome | typeof TOO_LARGE> => {
      const s = engine.getState();
      if (s.blocked) {
        return { sent: false };
      }
      if (s.createDisabled) {
        return { sent: false, error: CREATE_DISABLED_MESSAGE };
      }
      // The engine would refuse it: nothing to leave a clipboard for.
      if (allTooLarge(items, s.limits)) {
        return TOO_LARGE;
      }
      try {
        const sent = await withRoom(() => engine.startClipboard(items));
        if (sent) {
          showBox(null);
        }
        return sent ? { sent } : { sent: false };
      } catch (err) {
        // Its limits came only once it was under way.
        if (err instanceof StartError) {
          return TOO_LARGE;
        }
        return { sent: false, error: startFailure(err, engine.getState()) };
      }
    },
    [engine, withRoom, showBox],
  );

  /** A start from the drop zone: what goes wrong shows under it. */
  const startHere = useCallback(
    async (items: NewItem[]) => {
      setError(null);
      setTooLarge(null);
      const outcome = await start(items);
      if ('tooLarge' in outcome) {
        setTooLarge(items);
        showBox('send');
      } else if (!outcome.sent && outcome.error !== undefined) {
        fail(outcome.error);
      }
    },
    [start, fail, showBox],
  );

  /** Log in to send it: logs in, then starts with what was too large before. */
  function logInToSend(items: NewItem[]) {
    const before = engine.getState().limits;
    // In the click's turn: the login opens a window.
    logIn()
      .then(async () => {
        setResending(true);
        await limitsAfterLogin(engine, before);
        await once(() => startHere(items));
      })
      // Given up on: the notice stays, to log in again.
      .catch(() => {})
      .finally(() => setResending(false));
  }

  const addTo = useAddToClipboard();
  const over = usePasteAndDrop((to, items) => {
    const s = engine.getState();
    if (s.blocked) {
      return;
    }
    if (to === 'new') {
      // Creation disabled, the drop zone gives way to its message.
      if (!s.createDisabled) {
        void once(() => startHere(items));
      }
    } else {
      // A card takes items only while it may (data-drop-clipboard). A
      // refusal shows on the card, what fails later on each item.
      addTo(to.clipboardId, items);
    }
  });
  // A card lights up its own drop zone while a drag is over it.
  useShowDragOver(over);

  /** Text or Secret: what goes wrong shows in the pop-up. */
  const send = async (item: NewItem): Promise<SendOutcome> => {
    const outcome = (await once(() => start([item]))) ?? { sent: false };
    if ('tooLarge' in outcome) {
      const size = BigInt(encryptedSizeOf(item));
      return { sent: false, error: tooLargeMessage(engine.getState(), size) };
    }
    return outcome;
  };

  async function pasteSystemClipboard() {
    if (reading.current) {
      return;
    }
    setError(null);
    setTooLarge(null);
    let items: NewItem[];
    reading.current = true;
    setBusyReading(true);
    try {
      items = await readSystemClipboard();
    } catch {
      fail(readFailedMessage());
      return;
    } finally {
      reading.current = false;
      setBusyReading(false);
    }
    if (items.length === 0) {
      fail(CLIPBOARD_EMPTY_MESSAGE);
      return;
    }
    await once(() => startHere(items));
  }

  if (blocked) {
    return (
      <div className="start">
        <div className="paper" style={{ gridColumn: '1 / -1' }}>
          <div className="drop">
            <span className="ic">
              <Icon
                name="lock"
                size={28}
                strokeWidth={2.2}
                stroke="var(--brand)"
              />
            </span>
            <h3>{BLOCKED_MESSAGE.say()}</h3>
          </div>
        </div>
      </div>
    );
  }

  const box: StartBox | null = receiveOpen
    ? 'receive'
    : sendOpen
      ? 'send'
      : null;

  function toggleBox(which: StartBox) {
    setError(null);
    setTooLarge(null);
    showBox(box === which ? null : which);
  }

  /** Close, in a box: the button that opened it gets the focus back. */
  function closeBox() {
    (box === 'receive' ? receiveButton : sendButton).current?.focus();
    setError(null);
    setTooLarge(null);
    showBox(null);
  }

  const dropZone = createDisabled ? (
    <CreationDisabled />
  ) : (
    <>
      <div className={over === 'new' ? 'drop hover' : 'drop'}>
        {/* For a mouse or a finger: Choose files, under it, is the button. */}
        <span
          className="ic pick"
          onClick={starting ? undefined : () => files.current?.click()}
        >
          <Icon
            name="upload"
            size={28}
            strokeWidth={2.2}
            stroke="var(--brand)"
          />
        </span>
        <h3>{t('start.dropAnything')}</h3>
        <p>
          {shortcut === undefined
            ? t('start.whatToDrop')
            : t('start.whatToDropShortcut', { shortcut })}
        </p>
        <div className="quick">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={starting}
            onClick={() => files.current?.click()}
          >
            {t('action.chooseFiles')}
          </button>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={starting || busyReading}
            onClick={() => void pasteSystemClipboard()}
          >
            {t('action.pasteClipboard')}
          </button>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={starting}
            onClick={() => setDialog('text')}
          >
            {t('start.text')}
          </button>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={starting}
            onClick={() => setDialog('secret')}
          >
            {t('start.secret')}
          </button>
        </div>
        <SizeLimit />
      </div>
      <div className="note">
        <Icon name="lock" size={13} strokeWidth={2.2} />
        {t('start.note')}
      </div>
      {error !== null && (
        <div className="note" role="alert" style={{ color: 'var(--warn)' }}>
          {error.say()}
        </div>
      )}
      {tooLarge !== null && (
        <TooLarge
          items={tooLarge}
          busy={resending}
          onLogIn={() => logInToSend(tooLarge)}
        />
      )}
    </>
  );

  return (
    <>
      {compact ? (
        <>
          <StartActions
            open={box}
            boxId={boxId}
            dragOver={over === 'new'}
            onToggle={toggleBox}
            sendRef={sendButton}
            receiveRef={receiveButton}
          />
          {box !== null && (
            <div className="start box" id={boxId}>
              {box === 'send' ? (
                <div className="paper">
                  <BoxHead
                    title={t('start.sendSomethingNew')}
                    onClose={closeBox}
                  />
                  {dropZone}
                </div>
              ) : (
                <Receive onClose={closeBox} />
              )}
            </div>
          )}
        </>
      ) : (
        <div className="start">
          <div className="paper">{dropZone}</div>
          <Receive />
        </div>
      )}
      {/* The file input and the pop-ups stay when the start area changes
          under them: a picker or a pop-up open then still sends. */}
      {!createDisabled && (
        <input
          ref={files}
          type="file"
          multiple
          hidden
          aria-label={t('action.chooseFiles')}
          onChange={(e) => {
            const chosen = Array.from(e.target.files ?? []);
            // So choosing the same files again is a change too.
            e.target.value = '';
            if (chosen.length > 0) {
              void once(() => startHere(chosen.map(newItemOf)));
            }
          }}
        />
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
