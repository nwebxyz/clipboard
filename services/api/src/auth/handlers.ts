import { Code, ConnectError, type HandlerContext } from '@connectrpc/connect';
import { unauthenticated } from '../errors';
import { callerKey } from '../pipeline';
import type { AuthCaller, PublicCaller } from './caller';

/*
 * The base of every handler: a `Public_<Domain>` class extends PublicHandler,
 * an `Auth_<Domain>` class extends AuthHandler, and implements its generated
 * service's methods. `this.caller(ctx)` is the only way a handler learns who
 * is calling.
 */

function callerOf(ctx: HandlerContext): PublicCaller {
  const caller = ctx.values.get(callerKey);
  if (caller === undefined) {
    // Only if a service were mounted without the pipeline.
    throw new ConnectError('No caller for this call.', Code.Internal);
  }
  return caller;
}

export abstract class PublicHandler {
  /** The caller; anonymous callers have no `user` and the tier `anonymous`. */
  protected caller(ctx: HandlerContext): PublicCaller {
    return callerOf(ctx);
  }
}

export abstract class AuthHandler {
  /** The signed-in caller. The pipeline already refused anyone else. */
  protected caller(ctx: HandlerContext): AuthCaller {
    const caller = callerOf(ctx);
    if (caller.user === undefined || caller.tier === 'anonymous') {
      throw unauthenticated();
    }
    return caller as AuthCaller;
  }
}
