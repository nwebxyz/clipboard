import type { NewItem } from '../client/types';

/*
 * The operating system's clipboard, through the browser's Clipboard API.
 * Named systemClipboard so it's never confused with a clipboard.now
 * clipboard. Reading takes a click (the browser may ask the person first),
 * and what it reads goes only to the engine, which encrypts it.
 */

/** The Clipboard API, or an error when the page has none (an insecure page). */
function api(): Clipboard {
  const systemClipboard = navigator.clipboard as Clipboard | undefined;
  if (systemClipboard === undefined) {
    throw new Error('This page has no access to the system clipboard.');
  }
  return systemClipboard;
}

/** `image/png` → `image.png`, the name browsers give a pasted image. */
function imageName(type: string): string {
  const subtype = type.slice('image/'.length).split(/[+;]/)[0];
  return `image.${subtype || 'png'}`;
}

/**
 * What the system clipboard holds, as items: its images, else its text as
 * one text item, else nothing. Rejects when the browser won't let the page
 * read it.
 */
export async function readSystemClipboard(): Promise<NewItem[]> {
  const systemClipboard = api();
  if (typeof systemClipboard.read !== 'function') {
    const text = await systemClipboard.readText();
    return text === '' ? [] : [{ kind: 'text', text }];
  }
  const images: NewItem[] = [];
  let text = '';
  for (const entry of await systemClipboard.read()) {
    const image = entry.types.find((t) => t.startsWith('image/'));
    if (image !== undefined) {
      const blob = await entry.getType(image);
      const file = new File([blob], imageName(image), { type: image });
      images.push({ kind: 'image', file });
    } else if (text === '' && entry.types.includes('text/plain')) {
      text = await (await entry.getType('text/plain')).text();
    }
  }
  if (images.length > 0) {
    return images;
  }
  return text === '' ? [] : [{ kind: 'text', text }];
}

/** Puts `text` on the system clipboard (a Copy button). */
export async function writeSystemClipboard(text: string): Promise<void> {
  await api().writeText(text);
}

/**
 * Whether this device has a paste shortcut to press. A phone or a tablet
 * (its main pointer is a finger) has no keyboard for one.
 */
export function hasPasteShortcut(): boolean {
  return !(window.matchMedia?.('(pointer: coarse)').matches ?? false);
}

/** The paste shortcut on this device: ⌘V on Apple devices, else Ctrl+V. */
export function pasteShortcut(): string {
  const nav = navigator as Navigator & {
    userAgentData?: { platform?: string };
  };
  const platform = nav.userAgentData?.platform || nav.platform || '';
  return /mac|iphone|ipad|ipod/i.test(platform) ? '⌘V' : 'Ctrl+V';
}
