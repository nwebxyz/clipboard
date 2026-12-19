import { ConnectError } from '@connectrpc/connect';
import type { ClipboardState, Engine } from '../types';

/* Helpers the engine tests share. */

export function clipboardOf(engine: Engine, id: string): ClipboardState {
  const c = engine.getState().clipboards.find((x) => x.clipboard.id === id);
  if (!c) {
    throw new Error('no such clipboard in the state');
  }
  return c;
}

/** The ConnectError `p` rejects with. Fails when it resolves. */
export async function rejection(p: Promise<unknown>): Promise<ConnectError> {
  try {
    await p;
  } catch (err) {
    return ConnectError.from(err);
  }
  throw new Error('expected a rejection');
}
