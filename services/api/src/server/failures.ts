import { ConnectError, type Interceptor } from '@connectrpc/connect';
import { unavailable } from '../errors';
import { errorName, log } from '../log';

/*
 * Errors a handler means are ConnectErrors and pass through. Anything else
 * (a store gone mid-call: Redis, the database) is `unavailable` to the
 * client, and is logged by name here. Its message can name internal hosts,
 * so it never leaves the API.
 */

function failure(err: unknown): unknown {
  if (err instanceof ConnectError) {
    return err;
  }
  log.error('call failed', { error: errorName(err) });
  return unavailable();
}

async function* guarded<T>(messages: AsyncIterable<T>): AsyncIterable<T> {
  try {
    yield* messages;
  } catch (err) {
    throw failure(err);
  }
}

export const storeFailures: Interceptor = (next) => async (req) => {
  try {
    const res = await next(req);
    return res.stream ? { ...res, message: guarded(res.message) } : res;
  } catch (err) {
    throw failure(err);
  }
};
