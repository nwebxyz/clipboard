import {
  Code,
  ConnectError,
  type Interceptor,
  type Transport,
} from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-web';
import { toBase64Url } from '@clipboard/crypto';
import { AccessError_Reason, AccessErrorSchema } from '@clipboard/proto-gen';
import { type AccessGate, accessReasonOf } from './access.js';

export interface ClientInterceptorDeps {
  /** The device secret, read on every call. Never logged or put in an error. */
  secret: () => Uint8Array;
  /**
   * The login token for this call, or null when logged out. If it rejects, the
   * call fails with that error and nothing is sent: it is not sent anonymously.
   */
  token: () => Promise<string | null>;
  gate: AccessGate;
  /** Called once per `REASON_LOGIN_REQUIRED` error. Must not throw. */
  onLoginRequired: () => void;
}

/**
 * The interceptors every call goes through, outermost first:
 *
 * 1. The access interceptor: fails fast once the gate is blocked, and acts on
 *    the `AccessError` of a failed call before anything else sees it.
 * 2. The identity interceptor: adds `x-device-secret` (base64url) to every
 *    call and `Authorization: Bearer` when logged in.
 *
 * `REASON_IP_BLOCKED` blocks the gate. From then on every call is refused
 * without reaching the server, with a PermissionDenied that carries the same
 * `AccessError` detail. `REASON_LOGIN_REQUIRED` calls `onLoginRequired`. In both
 * cases, and for any other error, the caller gets the very error the transport
 * threw: the interceptor only looks at it.
 *
 * It handles unary and server-streaming calls alike. A stream is gated when it
 * opens. Over fetch, Connect carries a stream's errors, details included, in
 * its closing message, so an `AccessError` normally reaches the caller as the
 * error of the stream's iteration, not of the open. The interceptor therefore
 * classifies errors thrown by the open and by the iteration, at any point of
 * the stream. An error in the middle of a stream marks the gate in the same way,
 * so a reconnect right after is refused. Messages that arrived before it are
 * delivered as usual.
 */
export function clientInterceptors(deps: ClientInterceptorDeps): Interceptor[] {
  const { gate } = deps;

  // Acts on an AccessError, then hands the same error back.
  const classify = (err: unknown): unknown => {
    const reason = accessReasonOf(err);
    if (reason === AccessError_Reason.IP_BLOCKED) {
      gate.markBlocked();
    } else if (reason === AccessError_Reason.LOGIN_REQUIRED) {
      deps.onLoginRequired();
    }
    return err;
  };

  const access: Interceptor = (next) => async (req) => {
    if (gate.blocked) throw blockedError();
    let res;
    try {
      res = await next(req);
    } catch (err) {
      throw classify(err);
    }
    if (!res.stream) return res;
    return { ...res, message: classifyIteration(res.message, classify) };
  };

  const identify: Interceptor = (next) => async (req) => {
    req.header.set('x-device-secret', toBase64Url(deps.secret()));
    const token = await deps.token();
    if (token) req.header.set('authorization', `Bearer ${token}`);
    return await next(req);
  };

  return [access, identify];
}

// The same reason as the server's error, so the caller classifies both alike.
// The message is fixed text: it never holds the secret or a token.
function blockedError(): ConnectError {
  return new ConnectError(
    'Access from your network is blocked.',
    Code.PermissionDenied,
    undefined,
    [
      {
        desc: AccessErrorSchema,
        value: { reason: AccessError_Reason.IP_BLOCKED },
      },
    ],
  );
}

// Passes the messages through, and shows each error that ends the iteration to
// `classify` before rethrowing it unchanged. Stopping early (`break`) is passed
// on to `source`.
async function* classifyIteration<T>(
  source: AsyncIterable<T>,
  classify: (err: unknown) => unknown,
): AsyncGenerator<T, void, undefined> {
  try {
    yield* source;
  } catch (err) {
    throw classify(err);
  }
}

/**
 * A browser transport for the binary Connect protocol. With `keepalive` every
 * request is sent with fetch's `keepalive: true`, which lets a request started
 * as the tab goes away finish. Browsers cap such a request's body at 64 KiB.
 *
 * `fetch` is looked up on each call, so a replaced `globalThis.fetch` is used.
 */
export function createHttpTransport(
  baseUrl: string,
  interceptors: Interceptor[],
  opts: { keepalive?: boolean } = {},
): Transport {
  const keepalive = opts.keepalive === true;
  return createConnectTransport({
    baseUrl,
    useBinaryFormat: true,
    interceptors,
    fetch: (input, init) =>
      globalThis.fetch(input, keepalive ? { ...init, keepalive: true } : init),
  });
}
