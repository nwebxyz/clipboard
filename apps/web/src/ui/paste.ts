import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { NewItem } from '../client/types';

/*
 * Where a paste (⌘V / Ctrl+V) or a drop goes. The whole page listens: in a
 * text field it types as usual; over a card that takes items
 * (`data-drop-clipboard`, set by the card) it goes to that clipboard; over
 * one that doesn't (`data-no-drop`: closed, waiting, an invite, its owner
 * gone) it's refused; anywhere else it starts a new clipboard, as the start
 * area does.
 */

export type PasteTarget = { clipboardId: string } | 'new' | 'ignore';
/** A paste or drop that goes somewhere. */
export type Destination = Exclude<PasteTarget, 'ignore'>;

const TEXT_FIELD =
  'input, textarea, [contenteditable]:not([contenteditable="false"])';
// A pop-up is open over the page: what's pasted in it isn't for the page.
const POP_UP = '[role="dialog"], .MuiModal-root';

function elementOf(target: EventTarget | null): Element | null {
  if (target instanceof Element) {
    return target;
  }
  // A text node (some browsers aim drag events at one): its element.
  if (target instanceof Node) {
    return target.parentElement;
  }
  return null;
}

/**
 * Where a paste or drop aimed at `target` goes: `'ignore'` inside a text
 * field (or a pop-up) or an element with `data-no-drop`, the card's
 * clipboard inside an element with `data-drop-clipboard`, otherwise `'new'`.
 */
export function pasteTarget(target: EventTarget | null): PasteTarget {
  const el = elementOf(target);
  if (el === null) {
    return 'new';
  }
  if (el.closest(TEXT_FIELD) !== null || el.closest(POP_UP) !== null) {
    return 'ignore';
  }
  const zone = el.closest<HTMLElement>('[data-drop-clipboard], [data-no-drop]');
  if (zone === null) {
    return 'new';
  }
  const id = zone.getAttribute('data-drop-clipboard');
  return id ? { clipboardId: id } : 'ignore';
}

/** A file as an item: an image item for an image, else a file item. */
export function newItemOf(file: File): NewItem {
  return file.type.startsWith('image/')
    ? { kind: 'image', file }
    : { kind: 'file', file };
}

/**
 * What a paste or drop carries, as items: one per file, else its text as one
 * text item (kept exactly as it is), else nothing.
 */
export function itemsFromTransfer(data: DataTransfer | null): NewItem[] {
  if (data === null) {
    return [];
  }
  const files = Array.from(data.files ?? []);
  if (files.length > 0) {
    return files.map(newItemOf);
  }
  const text = data.getData('text/plain');
  return text === '' ? [] : [{ kind: 'text', text }];
}

const typesOf = (data: DataTransfer | null) => Array.from(data?.types ?? []);
const hasFiles = (data: DataTransfer | null) => typesOf(data).includes('Files');
const carriesItems = (data: DataTransfer | null) =>
  hasFiles(data) || typesOf(data).includes('text/plain');
/**
 * A drag that carries files came from outside the page, whatever the page
 * last saw: its dragend may never have come (the dragged node went), and a
 * file the page doesn't take, the browser opens in its place.
 */
const isFromOutside = hasFiles;

function sameDestination(a: Destination | null, b: Destination | null) {
  if (a === null || b === null || a === 'new' || b === 'new') {
    return a === b;
  }
  return a.clipboardId === b.clipboardId;
}

/**
 * Refuses files dropped on a page that takes none: the browser would open
 * them in place of the app, and end the tab's clipboards.
 */
export function useRefuseFileDrops(): void {
  useEffect(() => {
    function refuse(e: DragEvent) {
      const data = e.dataTransfer;
      if (data !== null && hasFiles(data)) {
        e.preventDefault();
        data.dropEffect = 'none';
      }
    }
    document.addEventListener('dragover', refuse);
    document.addEventListener('drop', refuse);
    return () => {
      document.removeEventListener('dragover', refuse);
      document.removeEventListener('drop', refuse);
    };
  }, []);
}

/**
 * Listens for pastes and drops on the whole page and hands each one that
 * goes somewhere, with its items, to `onItems`. Returns where a drag over
 * the page would drop now, for the drop zone under it to light up.
 *
 * A file dragged over a text field, or a card that takes no items, is
 * refused there: dropped, the browser would open it in place of the page,
 * and the tab's clipboards with it.
 * A drag that began on the page (a selection, a link, the logo) is left to
 * the browser: only what comes from outside it is sent.
 */
export function usePasteAndDrop(
  onItems: (to: Destination, items: NewItem[]) => void,
): Destination | null {
  const latest = useRef(onItems);
  useLayoutEffect(() => {
    latest.current = onItems;
  });
  const [over, setOver] = useState<Destination | null>(null);

  useEffect(() => {
    const show = (next: Destination | null) =>
      setOver((prev) => (sameDestination(prev, next) ? prev : next));
    // A drag that began on the page, until it ends.
    let fromPage = false;

    function onPaste(e: ClipboardEvent) {
      const to = pasteTarget(e.target);
      if (to === 'ignore') {
        return;
      }
      const items = itemsFromTransfer(e.clipboardData);
      if (items.length === 0) {
        return;
      }
      e.preventDefault();
      latest.current(to, items);
    }

    function onDragOver(e: DragEvent) {
      const data = e.dataTransfer;
      if (isFromOutside(data)) {
        fromPage = false;
      }
      if (fromPage || !carriesItems(data)) {
        return;
      }
      const to = pasteTarget(e.target);
      if (to === 'ignore') {
        show(null);
        if (data !== null && hasFiles(data)) {
          e.preventDefault();
          data.dropEffect = 'none';
        }
        return;
      }
      e.preventDefault();
      if (data !== null) {
        data.dropEffect = 'copy';
      }
      show(to);
    }

    function onDragLeave(e: DragEvent) {
      // Only when the drag leaves the page (nothing it enters): between two
      // of its elements, the next dragover says where it is.
      if (!e.relatedTarget) {
        show(null);
      }
    }

    function onDrop(e: DragEvent) {
      show(null);
      const data = e.dataTransfer;
      // A drag from the page ends here (a text field takes it as typed).
      const ownDrag = fromPage && !isFromOutside(data);
      fromPage = false;
      if (ownDrag || !carriesItems(data)) {
        return;
      }
      const to = pasteTarget(e.target);
      if (to === 'ignore') {
        if (hasFiles(data)) {
          e.preventDefault();
        }
        return;
      }
      e.preventDefault();
      const items = itemsFromTransfer(data);
      if (items.length > 0) {
        latest.current(to, items);
      }
    }

    // A drag its own handler cancelled never starts, nor ends.
    const onDragStart = (e: DragEvent) => {
      if (!e.defaultPrevented) {
        fromPage = true;
      }
    };
    const onDragEnd = () => {
      fromPage = false;
      show(null);
    };

    document.addEventListener('paste', onPaste);
    document.addEventListener('dragstart', onDragStart);
    document.addEventListener('dragover', onDragOver);
    document.addEventListener('dragleave', onDragLeave);
    document.addEventListener('drop', onDrop);
    document.addEventListener('dragend', onDragEnd);
    return () => {
      document.removeEventListener('paste', onPaste);
      document.removeEventListener('dragstart', onDragStart);
      document.removeEventListener('dragover', onDragOver);
      document.removeEventListener('dragleave', onDragLeave);
      document.removeEventListener('drop', onDrop);
      document.removeEventListener('dragend', onDragEnd);
    };
  }, []);

  return over;
}
