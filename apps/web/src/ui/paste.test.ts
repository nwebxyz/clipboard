// @vitest-environment jsdom
import { afterEach, describe, expect, test } from 'vitest';
import { itemsFromTransfer, newItemOf, pasteTarget } from './paste';

afterEach(() => {
  document.body.innerHTML = '';
});

/** Puts `html` in the page and returns the element with `id`. */
function place(html: string, id: string): HTMLElement {
  document.body.innerHTML = html;
  const el = document.getElementById(id);
  if (el === null) {
    throw new Error(`no #${id}`);
  }
  return el;
}

/** What a paste or drop event carries, as tests can build it. */
function transfer(files: File[], text = ''): DataTransfer {
  return {
    files,
    types: [...(files.length > 0 ? ['Files'] : []), 'text/plain'],
    getData: (type: string) => (type === 'text/plain' ? text : ''),
  } as unknown as DataTransfer;
}

describe('pasteTarget', () => {
  test('a text field types what is pasted: input, textarea, contenteditable', () => {
    expect(pasteTarget(place('<input id="t" />', 't'))).toBe('ignore');
    expect(pasteTarget(place('<textarea id="t"></textarea>', 't'))).toBe(
      'ignore',
    );
    expect(pasteTarget(place('<div id="t" contenteditable></div>', 't'))).toBe(
      'ignore',
    );
    expect(
      pasteTarget(
        place('<div contenteditable="true"><b id="t">x</b></div>', 't'),
      ),
    ).toBe('ignore');
  });

  test('a contenteditable="false" element is not a text field', () => {
    expect(
      pasteTarget(place('<div id="t" contenteditable="false"></div>', 't')),
    ).toBe('new');
  });

  test("inside a card's drop zone: that clipboard", () => {
    const html =
      '<div data-drop-clipboard="clipboard-7q4kx9"><p><button id="t">Add</button></p></div>';
    expect(pasteTarget(place(html, 't'))).toEqual({
      clipboardId: 'clipboard-7q4kx9',
    });
    const card = place(
      '<div id="t" data-drop-clipboard="clipboard-r8f2zd"></div>',
      't',
    );
    expect(pasteTarget(card)).toEqual({ clipboardId: 'clipboard-r8f2zd' });
  });

  test('a text node inside a card goes to the card', () => {
    const card = place(
      '<div id="t" data-drop-clipboard="clipboard-7q4kx9">some text</div>',
      't',
    );
    expect(pasteTarget(card.firstChild)).toEqual({
      clipboardId: 'clipboard-7q4kx9',
    });
  });

  test('inside a card that takes no items (data-no-drop): refused', () => {
    const html =
      '<div data-no-drop><p><button id="t">Dismiss</button></p></div>';
    expect(pasteTarget(place(html, 't'))).toBe('ignore');
    const card = place('<div id="t" data-no-drop>some text</div>', 't');
    expect(pasteTarget(card)).toBe('ignore');
    expect(pasteTarget(card.firstChild)).toBe('ignore');
  });

  test('a text field inside a card still types', () => {
    const html =
      '<div data-drop-clipboard="clipboard-7q4kx9"><input id="t" /></div>';
    expect(pasteTarget(place(html, 't'))).toBe('ignore');
  });

  test('the page, the document or nothing: a new clipboard', () => {
    expect(pasteTarget(document.body)).toBe('new');
    expect(pasteTarget(document)).toBe('new');
    expect(pasteTarget(window)).toBe('new');
    expect(pasteTarget(null)).toBe('new');
    expect(pasteTarget(place('<p><span id="t">x</span></p>', 't'))).toBe('new');
  });

  test('inside a pop-up: left alone', () => {
    const html = '<div role="dialog"><button id="t">Send</button></div>';
    expect(pasteTarget(place(html, 't'))).toBe('ignore');
  });
});

describe('itemsFromTransfer', () => {
  const pdf = new File(['%PDF'], 'report.pdf', { type: 'application/pdf' });
  const png = new File(['png'], 'photo.png', { type: 'image/png' });

  test('one item per file; images are image items', () => {
    expect(itemsFromTransfer(transfer([pdf, png]))).toEqual([
      { kind: 'file', file: pdf },
      { kind: 'image', file: png },
    ]);
  });

  test('files win over the text that comes with them', () => {
    expect(itemsFromTransfer(transfer([pdf], 'report.pdf'))).toEqual([
      { kind: 'file', file: pdf },
    ]);
  });

  test('text alone is a text item, kept as it is', () => {
    expect(itemsFromTransfer(transfer([], '  two\nlines '))).toEqual([
      { kind: 'text', text: '  two\nlines ' },
    ]);
  });

  test('nothing to send: no items', () => {
    expect(itemsFromTransfer(transfer([]))).toEqual([]);
    expect(itemsFromTransfer(null)).toEqual([]);
  });

  test('newItemOf tells images from other files by type', () => {
    expect(newItemOf(png)).toEqual({ kind: 'image', file: png });
    expect(newItemOf(new File(['x'], 'x'))).toEqual({
      kind: 'file',
      file: expect.any(File),
    });
  });
});
