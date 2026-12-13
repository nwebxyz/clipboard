import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';
import type { Destination } from './paste.js';

/*
 * Where a drag over the page would drop now, for every drop zone on it: the
 * start area's handler (usePasteAndDrop) tells it, and a card lights up its
 * own zone while the drag is over it.
 */

interface DragOver {
  over: Destination | null;
  show(over: Destination | null): void;
}

const DragOverContext = createContext<DragOver>({
  over: null,
  show: () => {},
});

export function DragOverProvider({ children }: { children?: ReactNode }) {
  const [over, show] = useState<Destination | null>(null);
  const value = useMemo(() => ({ over, show }), [over]);
  return <DragOverContext value={value}>{children}</DragOverContext>;
}

/** Tells every drop zone where a drag would drop now (the start area does). */
export function useShowDragOver(over: Destination | null): void {
  const { show } = useContext(DragOverContext);
  useLayoutEffect(() => show(over), [show, over]);
}

/** Whether a drag over the page would drop into clipboard `id` now. */
export function useDraggedOver(id: string): boolean {
  const { over } = useContext(DragOverContext);
  return over !== null && over !== 'new' && over.clipboardId === id;
}
