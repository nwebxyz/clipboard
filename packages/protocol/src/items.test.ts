import { Item_Kind } from '@clipboard/proto-gen';
import { describe, expect, test } from 'vitest';
import {
  FILE_NAME_MAX,
  IMAGE_PREVIEW_MAX_BYTES,
  TEXT_PREVIEW_MAX,
  buildItemHeader,
  cutCodePoints,
} from './items.js';

const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe('limits', () => {
  test('are 255 for a file name, 80 for a text preview and 4096 bytes for an image preview', () => {
    expect(FILE_NAME_MAX).toBe(255);
    expect(TEXT_PREVIEW_MAX).toBe(80);
    expect(IMAGE_PREVIEW_MAX_BYTES).toBe(4096);
  });
});

describe('cutCodePoints', () => {
  test('leaves a short string alone', () => {
    expect(cutCodePoints('hello', 10)).toBe('hello');
  });

  test('leaves a string of exactly max code points alone', () => {
    expect(cutCodePoints('abc', 3)).toBe('abc');
  });

  test('cuts a 300-character name to 255 code points', () => {
    const cut = cutCodePoints('a'.repeat(300), FILE_NAME_MAX);
    expect(cut).toBe('a'.repeat(255));
  });

  test('cuts 300 emoji to 255 emoji and never splits a surrogate pair', () => {
    const cut = cutCodePoints('😀'.repeat(300), FILE_NAME_MAX);
    expect(cut).toBe('😀'.repeat(255));
    expect(cut.length).toBe(510);
    expect(cut).not.toMatch(LONE_SURROGATE);
  });

  test('cuts a mix of one- and two-unit characters by code points', () => {
    expect(cutCodePoints('a😀b😀c', 4)).toBe('a😀b😀');
  });

  test('cuts to zero', () => {
    expect(cutCodePoints('abc', 0)).toBe('');
  });

  test('handles the empty string', () => {
    expect(cutCodePoints('', 5)).toBe('');
  });
});

describe('buildItemHeader', () => {
  test('a text item gets a preview of 80 code points and its length in code points', () => {
    const text = '😀'.repeat(100) + 'tail';
    const header = buildItemHeader({
      kind: Item_Kind.TEXT,
      mimeType: 'text/plain',
      contentSize: 123n,
      text,
    });
    expect(header.textPreview).toBe('😀'.repeat(80));
    expect(header.textPreview).not.toMatch(LONE_SURROGATE);
    expect(header.textLength).toBe(104);
    expect(header.mimeType).toBe('text/plain');
    expect(header.contentSize).toBe(123n);
  });

  test('a text item has no file name, even when one is passed', () => {
    const header = buildItemHeader({
      kind: Item_Kind.TEXT,
      mimeType: 'text/plain',
      contentSize: 5n,
      text: 'hello',
      fileName: 'ignored.txt',
    });
    expect(header.fileName).toBeUndefined();
    expect(header.textPreview).toBe('hello');
    expect(header.textLength).toBe(5);
  });

  test('a short text is previewed whole', () => {
    const header = buildItemHeader({
      kind: Item_Kind.TEXT,
      mimeType: 'text/plain',
      contentSize: 5n,
      text: 'hello',
    });
    expect(header.textPreview).toBe('hello');
  });

  test('a file gets a cut file name and no text fields', () => {
    const header = buildItemHeader({
      kind: Item_Kind.FILE,
      mimeType: 'application/pdf',
      contentSize: 2_000_000n,
      fileName: 'n'.repeat(300),
      text: 'must not be used',
    });
    expect(header.fileName).toBe('n'.repeat(255));
    expect(header.textPreview).toBeUndefined();
    expect(header.textLength).toBeUndefined();
    expect(header.imagePreview).toBeUndefined();
    expect(header.contentSize).toBe(2_000_000n);
  });

  test('a file name of emoji is cut to 255 code points without a lone surrogate', () => {
    const header = buildItemHeader({
      kind: Item_Kind.FILE,
      mimeType: 'application/octet-stream',
      contentSize: 1n,
      fileName: '😀'.repeat(300),
    });
    expect(header.fileName).toBe('😀'.repeat(255));
    expect(header.fileName).not.toMatch(LONE_SURROGATE);
  });

  test('a file without a name has no file name field', () => {
    const header = buildItemHeader({
      kind: Item_Kind.FILE,
      mimeType: 'application/octet-stream',
      contentSize: 1n,
    });
    expect(header.fileName).toBeUndefined();
  });

  test('an image keeps a preview of at most 4096 bytes', () => {
    const preview = new Uint8Array(IMAGE_PREVIEW_MAX_BYTES).fill(7);
    const header = buildItemHeader({
      kind: Item_Kind.IMAGE,
      mimeType: 'image/png',
      contentSize: 9n,
      fileName: 'photo.png',
      imagePreview: preview,
    });
    expect(header.imagePreview).toEqual(preview);
    expect(header.fileName).toBe('photo.png');
    expect(header.textPreview).toBeUndefined();
    expect(header.textLength).toBeUndefined();
  });

  test('an image preview over 4096 bytes is left out', () => {
    const header = buildItemHeader({
      kind: Item_Kind.IMAGE,
      mimeType: 'image/png',
      contentSize: 9n,
      fileName: 'photo.png',
      imagePreview: new Uint8Array(IMAGE_PREVIEW_MAX_BYTES + 1),
    });
    expect(header.imagePreview).toBeUndefined();
    expect(header.fileName).toBe('photo.png');
  });

  test('an image without a preview has none', () => {
    const header = buildItemHeader({
      kind: Item_Kind.IMAGE,
      mimeType: 'image/png',
      contentSize: 9n,
    });
    expect(header.imagePreview).toBeUndefined();
  });

  test('only images carry a preview', () => {
    const header = buildItemHeader({
      kind: Item_Kind.FILE,
      mimeType: 'application/pdf',
      contentSize: 9n,
      fileName: 'a.pdf',
      imagePreview: new Uint8Array(10),
    });
    expect(header.imagePreview).toBeUndefined();
  });

  test('a secret gets neither a text preview nor a file name', () => {
    const header = buildItemHeader({
      kind: Item_Kind.SECRET,
      mimeType: 'text/plain',
      contentSize: 12n,
      fileName: 'passwords.txt',
      text: 'hunter2',
      imagePreview: new Uint8Array(10),
    });
    expect(header.fileName).toBeUndefined();
    expect(header.textPreview).toBeUndefined();
    expect(header.textLength).toBeUndefined();
    expect(header.imagePreview).toBeUndefined();
    expect(header.mimeType).toBe('text/plain');
    expect(header.contentSize).toBe(12n);
  });

  test('unset fields are absent, not empty', () => {
    const secret = buildItemHeader({
      kind: Item_Kind.SECRET,
      mimeType: 'text/plain',
      contentSize: 1n,
    });
    const file = buildItemHeader({
      kind: Item_Kind.FILE,
      mimeType: 'a/b',
      contentSize: 1n,
      fileName: 'x',
    });
    for (const header of [secret, file]) {
      expect('textPreview' in header && header.textPreview !== undefined).toBe(
        false,
      );
    }
    expect(secret.fileName).toBeUndefined();
  });
});
