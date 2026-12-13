import { CODE_LENGTH, formatCode } from '@clipboard/protocol';

/*
 * Receive's field shows a code the way codes are shown (`7Q4-KX9`) while it's
 * typed: the dash comes in with the fourth character and goes with it, and
 * letters show in capitals. Nothing else changes: `O`, `I` and `L` stay as
 * typed, and characters that aren't in codes stay, so Join can say it isn't
 * one. Join reads the field as typed input (spaces and dashes don't count).
 */

/** Where the dash goes: after the third character. */
const GROUP = formatCode('0'.repeat(CODE_LENGTH)).indexOf('-');

/** What the field shows after an edit, and where its caret goes. */
export interface CodeEdit {
  value: string;
  caret: number;
}

/** The characters that count: no whitespace or dash, ASCII letters in capitals. */
function kept(text: string): string {
  return text
    .replace(/[\s-]+/g, '')
    .replace(/[a-z]+/g, (letters) => letters.toUpperCase());
}

function shown(chars: string): string {
  return chars.length > GROUP
    ? `${chars.slice(0, GROUP)}-${chars.slice(GROUP)}`
    : chars;
}

/** The caret's place in the field after `count` characters. */
function caretAfter(count: number): number {
  return count > GROUP ? count + 1 : count;
}

/**
 * The field after a person changed `prev` into `raw`, with the caret at
 * `caret` in `raw`. `inputType` is the input event's (`insertText`,
 * `deleteContentBackward`, `insertFromPaste`, …).
 */
export function editCode(
  prev: string,
  raw: string,
  caret: number,
  inputType = '',
): CodeEdit {
  // A pasted link: the code is what comes after its first `#`.
  const hash = raw.indexOf('#');
  if (hash >= 0) {
    const code = kept(raw.slice(hash + 1)).slice(0, CODE_LENGTH);
    return { value: shown(code), caret: caretAfter(code.length) };
  }
  const before = kept(prev);
  let chars = kept(raw);
  let count = kept(raw.slice(0, caret)).length;
  if (chars === before && raw.length < prev.length) {
    // Only the dash went: delete the character next to it instead.
    if (inputType === 'deleteContentForward') {
      chars = chars.slice(0, count) + chars.slice(count + 1);
    } else if (count > 0) {
      chars = chars.slice(0, count - 1) + chars.slice(count);
      count -= 1;
    }
  } else if (
    inputType === 'insertText' &&
    before.length >= CODE_LENGTH &&
    chars.length > before.length
  ) {
    // A whole code takes no more typed characters.
    return { value: prev, caret: caret - (raw.length - prev.length) };
  }
  chars = chars.slice(0, CODE_LENGTH);
  return {
    value: shown(chars),
    caret: caretAfter(Math.min(count, chars.length)),
  };
}
