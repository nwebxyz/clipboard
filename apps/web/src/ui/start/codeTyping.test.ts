import { describe, expect, test } from 'vitest';
import { editCode } from './codeTyping.js';

/** Types `text` at the end of `prev`, one character at a time, as a person would. */
function typed(prev: string, text: string): string {
  let value = prev;
  for (const ch of text) {
    value = editCode(value, value + ch, value.length + 1, 'insertText').value;
  }
  return value;
}

describe('editCode', () => {
  test('adds the dash once a fourth character is typed', () => {
    expect(typed('', 'ABC')).toBe('ABC');
    expect(editCode('ABC', 'ABCD', 4, 'insertText')).toEqual({
      value: 'ABC-D',
      caret: 5,
    });
    expect(typed('', '7Q4KX9')).toBe('7Q4-KX9');
  });

  test('shows ASCII letters in capitals', () => {
    expect(typed('', 'abc123')).toBe('ABC-123');
  });

  test('a typed dash or space is not doubled', () => {
    expect(typed('', '7Q4-KX9')).toBe('7Q4-KX9');
    expect(typed('', 'abc 000')).toBe('ABC-000');
    expect(typed('', '-')).toBe('');
  });

  test('removes the dash when the fourth character is deleted', () => {
    expect(editCode('ABC-D', 'ABC-', 4, 'deleteContentBackward')).toEqual({
      value: 'ABC',
      caret: 3,
    });
  });

  test('deleting the dash deletes the character next to it', () => {
    // Backspace just after the dash.
    expect(editCode('ABC-DEF', 'ABCDEF', 3, 'deleteContentBackward')).toEqual({
      value: 'ABD-EF',
      caret: 2,
    });
    // Delete just before it.
    expect(editCode('ABC-DEF', 'ABCDEF', 3, 'deleteContentForward')).toEqual({
      value: 'ABC-EF',
      caret: 3,
    });
  });

  test('keeps the caret by the character it was next to', () => {
    // Deleting B moves C to the left of the dash.
    expect(editCode('ABC-DEF', 'AC-DEF', 1, 'deleteContentBackward')).toEqual({
      value: 'ACD-EF',
      caret: 1,
    });
    // Typing X after A pushes C over the dash.
    expect(editCode('AB', 'AXB', 2, 'insertText')).toEqual({
      value: 'AXB',
      caret: 2,
    });
    expect(editCode('ABC-DE', 'AXBC-DE', 2, 'insertText')).toEqual({
      value: 'AXB-CDE',
      caret: 2,
    });
  });

  test('a full code takes no more typed characters', () => {
    expect(editCode('ABC-DEF', 'ABC-DEFG', 8, 'insertText')).toEqual({
      value: 'ABC-DEF',
      caret: 7,
    });
    expect(editCode('ABC-DEF', 'AXBC-DEF', 2, 'insertText')).toEqual({
      value: 'ABC-DEF',
      caret: 1,
    });
  });

  test('a paste keeps the code it holds, spaces and dashes dropped', () => {
    expect(editCode('', ' 7q4 kx9 ', 9, 'insertFromPaste')).toEqual({
      value: '7Q4-KX9',
      caret: 7,
    });
    expect(editCode('', '7Q4KX9AB', 8, 'insertFromPaste').value).toBe(
      '7Q4-KX9',
    );
  });

  test('a pasted link shows the code after its first #', () => {
    expect(
      editCode('', 'https://clipboard.example/#7Q4-KX9', 34, 'insertFromPaste'),
    ).toEqual({ value: '7Q4-KX9', caret: 7 });
  });

  test("characters that aren't in codes stay, so Join can say it isn't one", () => {
    expect(typed('', 'ab!')).toBe('AB!');
    expect(typed('', 'ABCU')).toBe('ABC-U');
    // Only ASCII letters change case: a dotless ı would pass for an I.
    expect(typed('', 'ı')).toBe('ı');
  });
});
