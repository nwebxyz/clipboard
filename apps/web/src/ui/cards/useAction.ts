import { useCallback, useRef, useState } from 'react';
import { ApproveError, type Engine } from '../../client/types';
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
export type Explain = string | ((err: unknown) => string | null);

/**
 * For Approve, Reject, Let in and Trust: why the owner tab won't (its
 * ApproveError says it), else `otherwise`.
 */
export function approveFailure(otherwise: string): Explain {
  return (err) =>
    err instanceof ApproveError ? err.message : failureMessage(err, otherwise);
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
  const [error, setError] = useState<string | null>(null);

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
            typeof explain === 'string'
              ? failureMessage(err, explain)
              : explain(err),
          );
        } finally {
          running.current = false;
          setBusy(false);
        }
      })();
    },
    [engine],
  );

  return { busy, error, run };
}
