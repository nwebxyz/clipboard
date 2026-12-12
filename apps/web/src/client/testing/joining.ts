import { formatCode } from '@clipboard/protocol';
import { expect, vi } from 'vitest';
import type { Engine, MemberView } from '../types.js';
import { clipboardOf } from './engine.js';

/* Helpers the joining tests share. */

export const CHECK_CODE = /^[0-9A-HJKMNP-TV-Z]{4}$/;

export const deviceIdOf = (e: Engine) => e.getState().self.deviceId;

export function first<T>(list: T[]): T {
  const [x] = list;
  if (x === undefined) throw new Error('expected one');
  return x;
}

/** The owner's row for `joiner`'s latest entry. */
export function rowOf(owner: Engine, id: string, joiner: Engine): MemberView {
  const row = clipboardOf(owner, id)
    .members.filter((m) => m.member.deviceId === deviceIdOf(joiner))
    .at(-1);
  if (!row) throw new Error('no row for this device');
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
