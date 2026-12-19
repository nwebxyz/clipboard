import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ClipboardState } from '../../client/types';
import { useEngine } from '../EngineContext';
import { clipboardsIn } from '../../client/clipboardsIn';
import { checkRoom } from './clipboardLimit';
import { type Choice, OneClipboardDialog } from './OneClipboardDialog';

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

/**
 * Runs `fn` (a start, a code join, accepting an invite) once this tab has
 * room for another clipboard: at once, or after the person left or closed
 * one, or logged in. The room is held until `fn` settles. Resolves `false`,
 * without calling `fn`, when they cancelled; `fn`'s rejection comes through
 * as it is. Adding to a clipboard needs no room.
 *
 * With `needed`, `fn` may not start a clipboard at all (an Invite that goes
 * to the clipboard this tab owns, if it owns one by then): `needed` is asked
 * once the starts and joins on their way have settled, and again each time
 * the room is decided anew (after a wait, or after a leave from the pop-up).
 * When it says no, `fn` runs at once, with no room held and nothing asked.
 */
export type WithRoom = (
  fn: () => Promise<unknown>,
  opts?: { needed(): boolean },
) => Promise<boolean>;

/** A place for one more clipboard, held while a start or join is on its way. */
interface Room {
  release(): void;
}

/** What `fn` gets when it needs no room: nothing is held. */
const NO_ROOM: Room = { release() {} };

const OneClipboardContext = createContext<WithRoom | null>(null);

export function useOneClipboard(): WithRoom {
  const withRoom = useContext(OneClipboardContext);
  if (withRoom === null) {
    throw new Error('No OneClipboardProvider above this component');
  }
  return withRoom;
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

  const withRoom = useMemo((): WithRoom => {
    function hold(): Room {
      held.current++;
      let holding = true;
      return {
        release() {
          if (!holding) {
            return;
          }
          holding = false;
          held.current--;
          for (const wake of waiting.current.splice(0)) {
            wake();
          }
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

    /**
     * A room once there's one, or `null` when the person cancelled. With
     * `needed`, it's asked each time before deciding, once the starts and
     * joins on their way have settled: when it says no, no room is held
     * (`NO_ROOM`) and nothing is asked.
     */
    async function ensureRoom(needed?: () => boolean): Promise<Room | null> {
      for (;;) {
        if (needed !== undefined) {
          await settled();
          if (!needed()) {
            return NO_ROOM;
          }
        }
        const s = engine.getState();
        const inNow = new Set(
          clipboardsIn(s.clipboards).map((c) => c.clipboard.id),
        );
        for (const id of left.current) {
          if (!inNow.has(id)) {
            left.current.delete(id);
          }
        }
        const check = checkRoom(s, held.current, left.current);
        if (check.kind === 'room') {
          return hold();
        }
        if (check.kind === 'wait') {
          await new Promise<void>((wake) => waiting.current.push(wake));
          continue;
        }
        const choice = await ask(check.list);
        if (choice === 'cancel') {
          return null;
        }
        if (choice === 'login') {
          return hold();
        }
        // Something else may have come in meanwhile: checked again.
        left.current.add(choice.left);
      }
    }

    /** Once no start or join holds a room. */
    async function settled(): Promise<void> {
      while (held.current > 0) {
        await new Promise<void>((wake) => waiting.current.push(wake));
      }
    }

    return async (fn, opts) => {
      const room = await ensureRoom(opts?.needed);
      if (room === null) {
        return false;
      }
      try {
        await fn();
      } finally {
        room.release();
      }
      return true;
    };
  }, [engine]);

  const done = useCallback((choice: Choice) => {
    const resolve = pending.current;
    pending.current = null;
    setRequest((r) => r && { ...r, open: false });
    resolve?.(choice);
  }, []);

  return (
    <OneClipboardContext value={withRoom}>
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
