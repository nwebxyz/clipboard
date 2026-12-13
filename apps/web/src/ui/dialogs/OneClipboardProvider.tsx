import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ClipboardState } from '../../client/types.js';
import { useEngine } from '../EngineContext.js';
import { checkRoom, clipboardsIn } from './clipboardLimit.js';
import { type Choice, OneClipboardDialog } from './OneClipboardDialog.js';

/*
 * Anonymous users are in one clipboard at a time (apps/web/CLAUDE.md): as
 * many as the stream's Limits.max_clipboards, one by default
 * (clipboardLimit.ts). Dropping, pasting, Text or Secret, a code (typed or
 * from a link) or accepting an invite while at that limit opens a pop-up
 * first: Log in, Leave (or Close) and continue, or Cancel. Nothing is asked
 * of the engine until the person chooses.
 *
 * A start or join on its way isn't in the engine's state until its call
 * returns, so each one holds its room until then: another one waits for it,
 * and asks once the clipboard it started or joined is there to leave.
 */

/** A place for one more clipboard, held while a start or join is on its way. */
export interface Room {
  /** The start or join ended: what it started or joined is in the state. */
  release(): void;
}

/**
 * Resolves a room once this tab has one for another clipboard: at once, or
 * after the person left or closed one, or logged in; `null` when they
 * cancelled. Call it before starting a clipboard, joining with a code or
 * accepting an invite, and release the room once that call ends. Adding to
 * a clipboard needs no room.
 */
export type EnsureRoom = () => Promise<Room | null>;

const OneClipboardContext = createContext<EnsureRoom | null>(null);

export function useOneClipboard(): EnsureRoom {
  const ensureRoom = useContext(OneClipboardContext);
  if (ensureRoom === null) {
    throw new Error('No OneClipboardProvider above this component');
  }
  return ensureRoom;
}

interface Request {
  id: number;
  list: ClipboardState[];
  open: boolean;
}

/** Gives `useOneClipboard` to the page, and shows its pop-up. */
export function OneClipboardProvider({ children }: { children?: ReactNode }) {
  const engine = useEngine();
  /** Rooms held by starts and joins on their way, and who waits for one. */
  const held = useRef(0);
  const waiting = useRef<(() => void)[]>([]);
  /** Left or closed from the pop-up, while the state still shows them. */
  const left = useRef(new Set<string>());
  const pending = useRef<((choice: Choice) => void) | null>(null);
  const lastId = useRef(0);
  const [request, setRequest] = useState<Request | null>(null);

  const ensureRoom = useMemo((): EnsureRoom => {
    function hold(): Room {
      held.current++;
      let holding = true;
      return {
        release() {
          if (!holding) return;
          holding = false;
          held.current--;
          for (const wake of waiting.current.splice(0)) wake();
        },
      };
    }

    function ask(list: ClipboardState[]): Promise<Choice> {
      // Asked again while the pop-up is open: the newer request takes it.
      pending.current?.('cancel');
      return new Promise<Choice>((resolve) => {
        pending.current = resolve;
        setRequest({ id: ++lastId.current, list, open: true });
      });
    }

    return async () => {
      for (;;) {
        const s = engine.getState();
        const inNow = new Set(
          clipboardsIn(s.clipboards).map((c) => c.clipboard.id),
        );
        for (const id of left.current) {
          if (!inNow.has(id)) left.current.delete(id);
        }
        const check = checkRoom(s, held.current, left.current);
        if (check.kind === 'room') return hold();
        if (check.kind === 'wait') {
          await new Promise<void>((wake) => waiting.current.push(wake));
          continue;
        }
        const choice = await ask(check.list);
        if (choice === 'cancel') return null;
        if (choice === 'login') return hold();
        // Something else may have come in meanwhile: checked again.
        left.current.add(choice.left);
      }
    };
  }, [engine]);

  const done = useCallback((choice: Choice) => {
    const resolve = pending.current;
    pending.current = null;
    setRequest((r) => r && { ...r, open: false });
    resolve?.(choice);
  }, []);

  return (
    <OneClipboardContext value={ensureRoom}>
      {children}
      {request && (
        <OneClipboardDialog
          key={request.id}
          open={request.open}
          list={request.list}
          onDone={done}
        />
      )}
    </OneClipboardContext>
  );
}
