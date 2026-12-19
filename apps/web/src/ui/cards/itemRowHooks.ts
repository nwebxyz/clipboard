import { UPLOADED_CHECK_SHOWN } from '@clipboard/config';
import { Item_State } from '@clipboard/proto-gen';
import { type RefObject, useEffect, useState } from 'react';

/* What an item row keeps track of over time (ItemRow.tsx). */

/** True for UPLOADED_CHECK_SHOWN once an own upload finishes while shown. */
export function useJustUploaded(state: Item_State): boolean {
  const [prev, setPrev] = useState(state);
  const [shown, setShown] = useState(false);
  if (prev !== state) {
    setPrev(state);
    if (prev === Item_State.UPLOADING && state === Item_State.READY) {
      setShown(true);
    }
  }
  useEffect(() => {
    if (!shown) {
      return undefined;
    }
    const timer = setTimeout(() => setShown(false), UPLOADED_CHECK_SHOWN);
    return () => clearTimeout(timer);
  }, [shown]);
  return shown;
}

/**
 * Hides a revealed secret again when anything folds it away: its member
 * row or its card. A folded `details` keeps its content in the page. So
 * does the home page while another page is open (App.tsx): its effects end
 * then, and that hides it too.
 */
export function useHideWhenFolded(
  row: RefObject<HTMLElement | null>,
  revealed: string | null,
  hide: () => void,
) {
  useEffect(() => hide, [hide]);
  useEffect(() => {
    if (revealed === null) {
      return undefined;
    }
    const folds: HTMLDetailsElement[] = [];
    let fold = row.current?.parentElement?.closest('details');
    while (fold) {
      folds.push(fold);
      fold = fold.parentElement?.closest('details');
    }
    const onToggle = (e: Event) => {
      if (!(e.currentTarget as HTMLDetailsElement).open) {
        hide();
      }
    };
    for (const f of folds) {
      f.addEventListener('toggle', onToggle);
    }
    return () => {
      for (const f of folds) {
        f.removeEventListener('toggle', onToggle);
      }
    };
  }, [row, revealed, hide]);
}
