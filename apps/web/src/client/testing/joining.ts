import type { Interceptor } from '@connectrpc/connect';
import { formatCode } from '@clipboard/protocol';
import { expect, vi } from 'vitest';
import type { Engine, MemberView } from '../types';
import { clipboardOf } from './engine';

/* Helpers the joining tests share. */

export const CHECK_CODE = /^[0-9A-HJKMNP-TV-Z]{4}$/;

export const deviceIdOf = (e: Engine) => e.getState().self.deviceId;

export function first<T>(list: T[]): T {
  const [x] = list;
  if (x === undefined) {
    throw new Error('expected one');
  }
  return x;
}

/** The owner's row for `joiner`'s latest entry. */
export function rowOf(owner: Engine, id: string, joiner: Engine): MemberView {
  const row = clipboardOf(owner, id)
    .members.filter((m) => m.member.deviceId === deviceIdOf(joiner))
    .at(-1);
  if (!row) {
    throw new Error('no row for this device');
  }
  return row;
}

/** Joins with the code and waits for the check code. */
export async function joinAndReveal(
  joiner: Engine,
  id: string,
  code: string,
): Promise<string> {
  expect(await joiner.joinByCode(formatCode(code))).toBe(id);
  await vi.waitFor(() =>
    expect(clipboardOf(joiner, id).join?.phase).toBe('revealed'),
  );
  const shown = clipboardOf(joiner, id).join?.checkCode;
  expect(shown).toMatch(CHECK_CODE);
  return shown ?? '';
}

/** Waits for both sides of a join to show their codes; returns both. */
export async function codesShown(owner: Engine, joiner: Engine, id: string) {
  await vi.waitFor(() => {
    expect(rowOf(owner, id, joiner).checkCode).toMatch(CHECK_CODE);
    expect(clipboardOf(joiner, id).join?.checkCode).toMatch(CHECK_CODE);
  });
  return {
    row: rowOf(owner, id, joiner),
    shown: clipboardOf(joiner, id).join?.checkCode,
  };
}

/**
 * The signatures a device sends with RevealJoin. On the way, `drop` takes
 * them out and `flip` changes a byte of each.
 */
export function reveals(edit?: 'drop' | 'flip') {
  const sent: (Uint8Array | undefined)[] = [];
  const intercept: Interceptor = (next) => (req) => {
    if (req.method.name === 'RevealJoin') {
      const m = req.message as { keySignature?: Uint8Array };
      sent.push(m.keySignature);
      if (edit === 'drop') {
        delete m.keySignature;
      }
      if (edit === 'flip' && m.keySignature) {
        m.keySignature = new Uint8Array(m.keySignature);
        m.keySignature[0] = (m.keySignature[0] ?? 0) ^ 1;
      }
    }
    return next(req);
  };
  return { sent, intercept };
}
