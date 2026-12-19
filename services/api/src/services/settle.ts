import { errorName, log } from '../log';

/**
 * Runs every step of what follows from a change that's already written; one
 * that fails is logged as `<domain>: <step> failed`, and the others still run.
 */
export async function settleAll(
  domain: string,
  steps: readonly [string, Promise<unknown>][],
): Promise<void> {
  const results = await Promise.allSettled(steps.map(([, p]) => p));
  results.forEach((result, i) => {
    if (result.status === 'rejected') {
      log.error(`${domain}: ${steps[i]![0]} failed`, {
        error: errorName(result.reason),
      });
    }
  });
}
