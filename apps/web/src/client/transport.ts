import {
  Code,
  ConnectError,
  createContextKey,
  type Interceptor,
  type Transport,
} from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-web';
import { CALL_WAIT } from '@clipboard/config';
import { toBase64Url } from '@clipboard/crypto';
import {
  AccessError_Reason,
  AccessErrorSchema,
  DeviceError_Reason,
  DeviceErrorSchema,
  PublicItemService,
} from '@clipboard/proto-gen';
import { type AccessGate, accessReasonOf } from './access';
import type { Clock } from './clock';

/**
 * The DeviceError reasons that refuse the device itself, whichever call they
 * answer (docs/devices.md, "Errors the client acts on"): the client makes a
 * new identity.
 */
const REFUSED_DEVICE = new Set([
  DeviceError_Reason.DEVICE_SECRET_INVALID,
  DeviceError_Reason.REGISTERED_TO_ANOTHER_USER,
  DeviceError_Reason.SIGNING_KEY_CHANGED,
]);

/**
 * Set in a call's `contextValues`, the call goes without the login token:
 * as this device alone (the leave before a new identity, which the API
 * would refuse with the token of an account the device isn't on).
 */
export const WITHOUT_LOGIN = createContextKey(false, {
  description: 'without the login token',
});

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
  /**
   * Called once per bare `unauthenticated` (no `DeviceError` detail) that
   * answers a call sent with a login token: the API refused the token
   * (docs/devices.md, "Errors the client acts on"). Must not throw.
   */
  onLoginRefused: () => void;
  /**
   * Called once per error that refuses the device itself (DeviceError
   * `REASON_DEVICE_SECRET_INVALID`, `REASON_REGISTERED_TO_ANOTHER_USER` or
   * `REASON_SIGNING_KEY_CHANGED`), with the secret the call was sent with:
   * the device may have changed since. Must not throw.
   */
  onDeviceRefused: (sentSecret: Uint8Array) => void;
}

/**
 * The interceptors every call goes through, outermost first:
 *
 * 1. The access interceptor: fails fast once the gate is blocked, and acts on
 *    the `AccessError` of a failed call before anything else sees it.
 * 2. The identity interceptor: adds `x-device-secret` (base64url) to every
 *    call and `Authorization: Bearer` when logged in, unless the call sets
 *    `WITHOUT_LOGIN`.
 *
 * `REASON_IP_BLOCKED` blocks the gate. From then on every call is refused
 * without reaching the server, with a PermissionDenied that carries the same
 * `AccessError` detail. `REASON_LOGIN_REQUIRED` calls `onLoginRequired`. A
 * `DeviceError` that refuses the device itself calls `onDeviceRefused`. A bare
 * `unauthenticated` to a call that carried a login token calls
 * `onLoginRefused`: the token is renewed before every call, so one refused
 * isn't sent again on purpose, and the caller fails as usual. In
 * every case, and for any other error, the caller gets the very error the
 * transport threw: the interceptor only looks at it.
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

  // Acts on an AccessError, a DeviceError that refuses the device sent as
  // `sent`, or a refused login token (`withToken`: the call carried one),
  // then hands the same error back.
  const classify = (
    err: unknown,
    sent: Uint8Array,
    withToken: () => boolean,
  ): unknown => {
    const reason = accessReasonOf(err);
    if (reason === AccessError_Reason.IP_BLOCKED) {
      gate.markBlocked();
    } else if (reason === AccessError_Reason.LOGIN_REQUIRED) {
      deps.onLoginRequired();
    } else if (err instanceof ConnectError) {
      const device = err.findDetails(DeviceErrorSchema)[0]?.reason;
      if (device !== undefined && REFUSED_DEVICE.has(device)) {
        deps.onDeviceRefused(sent);
      } else if (
        device === undefined &&
        err.code === Code.Unauthenticated &&
        withToken()
      ) {
        deps.onLoginRefused();
      }
    }
    return err;
  };

  const access: Interceptor = (next) => async (req) => {
    if (gate.blocked) {
      throw blockedError();
    }
    // The secret the identity interceptor sends: it reads it in this same
    // turn, before its first await.
    const sent = deps.secret();
    // The identity interceptor sets the token on this same request's header.
    const withToken = () => req.header.has('authorization');
    let res;
    try {
      res = await next(req);
    } catch (err) {
      throw classify(err, sent, withToken);
    }
    if (!res.stream) {
      return res;
    }
    return {
      ...res,
      message: classifyIteration(res.message, (err) =>
        classify(err, sent, withToken),
      ),
    };
  };

  const identify: Interceptor = (next) => async (req) => {
    req.header.set('x-device-secret', toBase64Url(deps.secret()));
    const token = req.contextValues.get(WITHOUT_LOGIN)
      ? null
      : await deps.token();
    if (token) {
      req.header.set('authorization', `Bearer ${token}`);
    }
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

/** The cause a call that got no answer within CALL_WAIT fails with. */
class NoAnswerInTime extends Error {
  constructor() {
    super('No answer came in time.');
    this.name = 'NoAnswerInTime';
  }
}

/** Whether `err` is that of a call that got no answer within CALL_WAIT. */
export function timedOut(err: unknown): boolean {
  return err instanceof ConnectError && err.cause instanceof NoAnswerInTime;
}

/**
 * Gives every request/response call CALL_WAIT for its answer, on `clock`. One
 * that gets none by then is cancelled (its signal aborts) and fails with
 * deadline_exceeded, which `timedOut` tells: the same as a dropped connection
 * for whatever handles one (items/drops.ts, a CreateClipboard or CreateItem
 * that may still have been made). It fails on time even when the network
 * under it doesn't heed the signal. The caller's own abort still ends the
 * call, and its timer with it.
 *
 * Left alone: the stream, which has its own watchdog (stream.ts), and
 * CompleteItem. The API's check of a very large item can take longer than
 * CALL_WAIT, and a CompleteItem cut short would go again, uncounted, as after
 * a drop: one that always takes longer would never end.
 */
export function callDeadline(clock: Clock): Interceptor {
  return (next) => async (req) => {
    if (req.stream || req.method === PublicItemService.method.completeItem) {
      return await next(req);
    }
    const outer = req.signal;
    const abort = new AbortController();
    let timer: number | undefined;
    const disarm = () => {
      if (timer !== undefined) {
        clock.clearTimeout(timer);
      }
      timer = undefined;
    };
    const onAbort = () => {
      disarm();
      abort.abort(outer.reason);
    };
    const timeUp = new Promise<never>((_, reject) => {
      if (outer.aborted) {
        return onAbort();
      }
      outer.addEventListener('abort', onAbort, { once: true });
      timer = clock.setTimeout(() => {
        const err = new ConnectError(
          'No answer came in time.',
          Code.DeadlineExceeded,
          undefined,
          undefined,
          new NoAnswerInTime(),
        );
        abort.abort(err);
        reject(err);
      }, CALL_WAIT);
    });
    try {
      return await Promise.race([
        next({ ...req, signal: abort.signal }),
        timeUp,
      ]);
    } finally {
      disarm();
      outer.removeEventListener('abort', onAbort);
    }
  };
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
