import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  pasteShortcut,
  readSystemClipboard,
  writeSystemClipboard,
} from './systemClipboard';

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A ClipboardItem as the browser hands it over: its types and their blobs. */
function entry(blobs: Record<string, Blob>) {
  return {
    types: Object.keys(blobs),
    getType: async (type: string) => {
      const blob = blobs[type];
      if (blob === undefined) {
        throw new Error(`no ${type}`);
      }
      return blob;
    },
  };
}

function stubNavigator(value: object) {
  vi.stubGlobal('navigator', value);
}

describe('readSystemClipboard', () => {
  test('text becomes one text item', async () => {
    stubNavigator({
      clipboard: {
        read: async () => [entry({ 'text/plain': new Blob(['hello\nworld']) })],
      },
    });
    expect(await readSystemClipboard()).toEqual([
      { kind: 'text', text: 'hello\nworld' },
    ]);
  });

  test('an image becomes an image item, named by its type', async () => {
    const png = new Blob(['png bytes'], { type: 'image/png' });
    stubNavigator({
      clipboard: {
        read: async () => [
          entry({ 'text/html': new Blob(['<img>']), 'image/png': png }),
        ],
      },
    });
    const items = await readSystemClipboard();
    expect(items).toHaveLength(1);
    const [item] = items;
    if (item?.kind !== 'image') {
      throw new Error('not an image item');
    }
    expect(item.file.name).toBe('image.png');
    expect(item.file.type).toBe('image/png');
    expect(await item.file.text()).toBe('png bytes');
  });

  test('images win over text', async () => {
    stubNavigator({
      clipboard: {
        read: async () => [
          entry({ 'text/plain': new Blob(['a caption']) }),
          entry({ 'image/svg+xml': new Blob(['<svg/>']) }),
        ],
      },
    });
    const items = await readSystemClipboard();
    expect(items.map((i) => i.kind)).toEqual(['image']);
    const [item] = items;
    if (item?.kind !== 'image') {
      throw new Error('not an image item');
    }
    expect(item.file.name).toBe('image.svg');
  });

  test('an empty clipboard gives no items', async () => {
    stubNavigator({ clipboard: { read: async () => [] } });
    expect(await readSystemClipboard()).toEqual([]);
    stubNavigator({
      clipboard: { read: async () => [entry({ 'text/plain': new Blob([]) })] },
    });
    expect(await readSystemClipboard()).toEqual([]);
  });

  test('without read(), it reads the text', async () => {
    stubNavigator({ clipboard: { readText: async () => 'just text' } });
    expect(await readSystemClipboard()).toEqual([
      { kind: 'text', text: 'just text' },
    ]);
  });

  test('a refusal, or no clipboard access at all, rejects', async () => {
    stubNavigator({
      clipboard: {
        read: async () => {
          throw new DOMException('Denied', 'NotAllowedError');
        },
      },
    });
    await expect(readSystemClipboard()).rejects.toThrow('Denied');
    stubNavigator({});
    await expect(readSystemClipboard()).rejects.toThrow();
  });
});

describe('writeSystemClipboard', () => {
  test('writes the text', async () => {
    const writeText = vi.fn(async () => {});
    stubNavigator({ clipboard: { writeText } });
    await writeSystemClipboard('s3cret');
    expect(writeText).toHaveBeenCalledWith('s3cret');
  });

  test('rejects without clipboard access', async () => {
    stubNavigator({});
    await expect(writeSystemClipboard('x')).rejects.toThrow();
  });
});

describe('pasteShortcut', () => {
  test('⌘V on Apple devices, Ctrl+V elsewhere', () => {
    stubNavigator({ platform: 'MacIntel' });
    expect(pasteShortcut()).toBe('⌘V');
    stubNavigator({ platform: 'iPhone' });
    expect(pasteShortcut()).toBe('⌘V');
    stubNavigator({ platform: '', userAgentData: { platform: 'macOS' } });
    expect(pasteShortcut()).toBe('⌘V');
    stubNavigator({ platform: 'Win32' });
    expect(pasteShortcut()).toBe('Ctrl+V');
    stubNavigator({ platform: 'Linux x86_64' });
    expect(pasteShortcut()).toBe('Ctrl+V');
    stubNavigator({});
    expect(pasteShortcut()).toBe('Ctrl+V');
  });
});
