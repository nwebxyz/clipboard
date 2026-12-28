import { useCallback, useRef, useState } from 'react';
import {
  ApproveError,
  type ApproveErrorReason,
  type Engine,
} from '../../client/types';
import { type Message, messageOf } from '../../i18n/message';
import { useEngine } from '../EngineContext';
import { failureMessage } from '../messages';

/*
 * A button's call to the engine, one at a time: busy while it runs, and
 * what went wrong, in words, for the place that was clicked. Nothing
 * retries it: the button is usable again once it ends.
 */

/**
 * What to say when it fails: the words for any failure (the busy message
 * when it was rate limited), or a function that picks them (`null`: say
 * nothing).
 */
export type Explain = Message | ((err: unknown) => Message | null);

const APPROVE_ERRORS: Record<ApproveErrorReason, Message> = {
  'not-owner': messageOf('cantApprove.notOwner'),
  'not-answered': messageOf('cantApprove.notAnswered'),
  'not-waiting': messageOf('cantApprove.notWaiting'),
  'not-revealed': messageOf('cantApprove.notRevealed'),
  'key-mismatch': messageOf('cantApprove.keyMismatch'),
  rejected: messageOf('cantApprove.rejected'),
  'own-device': messageOf('cantApprove.ownDevice'),
  'not-new-device': messageOf('cantApprove.notNewDevice'),
  'device-changed': messageOf('cantApprove.deviceChanged'),
};

/**
 * For Approve, Reject, Let in and Trust: why the owner tab won't (its
 * ApproveError's reason), else `otherwise`.
 */
export function approveFailure(otherwise: Message): Explain {
  return (err) =>
    err instanceof ApproveError
      ? APPROVE_ERRORS[err.reason]
      : failureMessage(err, otherwise);
}

export interface Action {
  busy: boolean;
  error: string | null;
  /**
   * Runs `work` unless an action is running. `work` starts at once, inside
   * the click, so it may open what needs the click (a save picker).
   */
  run(work: (engine: Engine) => Promise<unknown>, explain: Explain): void;
}

export function useAction(): Action {
  const engine = useEngine();
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Message | null>(null);

  const run = useCallback(
    (work: (engine: Engine) => Promise<unknown>, explain: Explain) => {
      if (running.current) {
        return;
      }
      running.current = true;
      setBusy(true);
      setError(null);
      void (async () => {
        try {
          await work(engine);
        } catch (err) {
          setError(
            typeof explain === 'function'
              ? explain(err)
              : failureMessage(err, explain),
          );
        } finally {
          running.current = false;
          setBusy(false);
        }
      })();
    },
    [engine],
  );

  return { busy, error: error?.say() ?? null, run };
}
