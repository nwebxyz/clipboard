import { AccessError_Reason } from '@clipboard/proto-gen';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';
import { accessReasonOf } from '../client/access';
import type { NewItem } from '../client/types';
import { type Message, messageOf } from '../i18n/message';
import { useEngine } from './EngineContext';
import { CREATE_DISABLED_MESSAGE, failureMessage } from './messages';
import type { Destination } from './paste';

/*
 * What the page's drop zones share. Where a drag over the page would drop
 * now: the start area's handler (usePasteAndDrop) tells it, and a card
 * lights up its own zone while the drag is over it. And why the last add to
 * a card's clipboard didn't happen: a paste or drop over the card goes
 * through the start area's handler, a button through the card's own zone,
 * and either refusal, or a system clipboard that couldn't be read, shows on
 * the card. One line per card, so the newest says it, and the next add
 * clears it. Once items exist, what fails shows on each item instead.
 */

interface DropZones {
  over: Destination | null;
  show(over: Destination | null): void;
  /** Why the last add to each clipboard was refused, by clipboard ID. */
  refused: ReadonlyMap<string, Message>;
  setRefused(id: string, why: Message | null): void;
}

const DropZonesContext = createContext<DropZones>({
  over: null,
  show: () => {},
  refused: new Map(),
  setRefused: () => {},
});

export function DropZonesProvider({ children }: { children?: ReactNode }) {
  const [over, show] = useState<Destination | null>(null);
  const [refused, setAll] = useState<ReadonlyMap<string, Message>>(new Map());
  const setRefused = useCallback((id: string, why: Message | null) => {
    setAll((prev) => {
      if (why === null && !prev.has(id)) {
        return prev;
      }
      const next = new Map(prev);
      if (why === null) {
        next.delete(id);
      } else {
        next.set(id, why);
      }
      return next;
    });
  }, []);
  const value = useMemo(
    () => ({ over, show, refused, setRefused }),
    [over, refused, setRefused],
  );
  return <DropZonesContext value={value}>{children}</DropZonesContext>;
}

/** Tells every drop zone where a drag would drop now (the start area does). */
export function useShowDragOver(over: Destination | null): void {
  const { show } = useContext(DropZonesContext);
  useLayoutEffect(() => show(over), [show, over]);
}

/** Whether a drag over the page would drop into clipboard `id` now. */
export function useDraggedOver(id: string): boolean {
  const { over } = useContext(DropZonesContext);
  return over !== null && over !== 'new' && over.clipboardId === id;
}

/** Why adding items was refused, in words: nothing was added. */
export function explainAdd(err: unknown): Message {
  if (accessReasonOf(err) === AccessError_Reason.LOGIN_REQUIRED) {
    return CREATE_DISABLED_MESSAGE;
  }
  return failureMessage(err, messageOf('failed.add'));
}

/** Adds items to a clipboard; a refusal shows on its card (`useAddRefused`). */
export function useAddToClipboard(): (id: string, items: NewItem[]) => void {
  const engine = useEngine();
  const { setRefused } = useContext(DropZonesContext);
  return useCallback(
    (id, items) => {
      setRefused(id, null);
      engine
        .addItems(id, items)
        .catch((err: unknown) => setRefused(id, explainAdd(err)));
    },
    [engine, setRefused],
  );
}

/** Why the last add to clipboard `id` didn't happen, or null. */
export function useAddRefused(id: string): string | null {
  return useContext(DropZonesContext).refused.get(id)?.say() ?? null;
}

/**
 * Says on a card why an add didn't happen (a system clipboard that couldn't
 * be read), or clears it (null) once one went through another way.
 */
export function useSetAddRefused(): (id: string, why: Message | null) => void {
  return useContext(DropZonesContext).setRefused;
}
