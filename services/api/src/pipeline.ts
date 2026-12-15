import type { ServerConfig } from '@clipboard/config';
import {
  AccessError_Reason,
  DeviceError_Reason,
  Tier,
} from '@clipboard/proto-gen';
import {
  Code,
  ConnectError,
  createContextKey,
  type Interceptor,
  type StreamRequest,
  type UnaryRequest,
} from '@connectrpc/connect';
import type { CallerUser, PublicCaller } from './auth/caller';
import { DEVICE_SECRET_HEADER, deviceIdFromHeader } from './auth/device';
import {
  type Identity,
  type IdentityVerifier,
  InvalidCredentialsError,
} from './auth/identity';
import {
  accessError,
  deviceError,
  rateLimited,
  unauthenticated,
  unavailable,
} from './errors';
import { log } from './log';
import {
  type ClientIpResolver,
  type IpBlocklist,
  ipGroup,
  lastEntryIpResolver,
} from './net/ip';
import { serviceKind } from './server/routes';
import { tierName } from './stores/records';
import type { RateLimiter } from './stores/rateLimiter';
import type { UserStore } from './stores/users';

/*
 * The per-call pipeline: one interceptor on every RPC, in this order
 * (services/api/CLAUDE.md, "Authentication"):
 *
 *   1. the public IP          4. public RPC: per-IP limit
 *   2. blocked IPs            5. the login
 *   3. the device             6. authenticated RPC: a login is required
 *                             7. authenticated RPC: per-user limit
 *                             8. signed in: the user and its tier, then the
 *                                caller checks (CB-6's device check)
 *                             9. the caller, for this.caller(ctx)
 *
 * Steps 1–3 do no I/O, and a call refused at a step costs nothing after it:
 * a refused call is never counted by a limit.
 */

/** What the server reads off the raw request before Connect sees it. */
export interface RequestInfo {
  readonly socketAddress?: string;
  /** TRUSTED_IP_HEADER's value, undefined when it isn't configured or sent. */
  readonly ipHeader?: string | string[];
}

export const requestInfoKey = createContextKey<RequestInfo>({});
export const callerKey = createContextKey<PublicCaller | undefined>(undefined);

/**
 * A check on a signed-in caller, run after its user is known. Throws a
 * ConnectError to refuse the call; any other error reads as `unavailable`.
 */
export type CallerCheck = (
  caller: PublicCaller,
  req: UnaryRequest | StreamRequest,
) => Promise<void>;

export interface PipelineDeps {
  readonly rateLimits: ServerConfig['rateLimits'];
  readonly defaultTier: ServerConfig['defaultTier'];
  readonly blocklist: IpBlocklist;
  readonly ipResolver?: ClientIpResolver;
  /** null: login off, every caller anonymous. */
  readonly verifier: IdentityVerifier | null;
  readonly rateLimiter: RateLimiter;
  /** Required with a verifier; null with login off. */
  readonly users: UserStore | null;
  readonly checks?: readonly CallerCheck[];
}

export function callerInterceptor(deps: PipelineDeps): Interceptor {
  const { verifier, users, rateLimiter, rateLimits, defaultTier } = deps;
  if (verifier !== null && users === null) {
    throw new Error('A login verifier needs a user store');
  }
  const resolver = deps.ipResolver ?? lastEntryIpResolver;
  const checks = deps.checks ?? [];
  const newUserTier = defaultTier === 'paid' ? Tier.PAID : Tier.FREE;

  return (next) => async (req) => {
    const kind = serviceKind(req.service);

    // 1. The public IP.
    const info = req.contextValues.get(requestInfoKey);
    const clientIp = resolver.resolve({
      headerValue: info.ipHeader,
      socketAddress: info.socketAddress,
    });
    if (clientIp === undefined) {
      throw new ConnectError(
        "Couldn't read the caller's address.",
        Code.Internal,
      );
    }

    // 2. Blocked IPs.
    if (deps.blocklist.isBlocked(clientIp)) {
      throw accessError(AccessError_Reason.IP_BLOCKED);
    }

    // 3. The device.
    const deviceId = await deviceIdFromHeader(
      req.header.get(DEVICE_SECRET_HEADER),
    );
    if (deviceId === undefined) {
      throw deviceError(
        Code.Unauthenticated,
        DeviceError_Reason.DEVICE_SECRET_INVALID,
        'Missing or malformed device secret.',
      );
    }
    const group = ipGroup(clientIp);

    // 4. Public RPC: per-IP limit.
    if (kind === 'public' && rateLimits.enabled) {
      await consume(rateLimiter, 'publicPerIp', group);
    }

    // 5. The login.
    const identity =
      verifier === null ? null : await verify(verifier, req.header);

    // 6. Authenticated RPC: a login is required.
    if (kind === 'auth' && identity === null) throw unauthenticated();

    // 7. Authenticated RPC: per-user limit.
    if (kind === 'auth' && rateLimits.enabled) {
      await consume(rateLimiter, 'authPerUser', identity!.userId);
    }

    // 8. Signed in: the user and its tier, then the caller checks.
    let caller: PublicCaller;
    const device = { id: deviceId };
    if (identity === null) {
      caller = { tier: 'anonymous', clientIp, ipGroup: group, device };
    } else {
      const user = await guard('user store', () =>
        users!.getOrCreate(identity.userId, newUserTier),
      );
      caller = {
        user: callerUser(identity),
        tier: tierName(user.tier, defaultTier),
        clientIp,
        ipGroup: group,
        device,
      };
      for (const check of checks) {
        await guard('caller check', () => check(caller, req));
      }
    }

    // 9. The caller, for this.caller(ctx).
    req.contextValues.set(callerKey, caller);
    return next(req);
  };
}

async function consume(
  limiter: RateLimiter,
  limit: 'publicPerIp' | 'authPerUser',
  subject: string,
): Promise<void> {
  const allowed = await guard('rate limiter', () =>
    limiter.consume(limit, subject),
  );
  if (!allowed) throw rateLimited();
}

async function verify(
  verifier: IdentityVerifier,
  headers: Headers,
): Promise<Identity | null> {
  try {
    return await verifier.verify(headers);
  } catch (err) {
    if (err instanceof InvalidCredentialsError) throw unauthenticated();
    log.error('login check failed', { error: errorName(err) });
    throw unavailable();
  }
}

/** Runs a store call; a ConnectError passes, any other failure is `unavailable`. */
async function guard<T>(what: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof ConnectError) throw err;
    log.error(`${what} failed`, { error: errorName(err) });
    throw unavailable();
  }
}

function callerUser(identity: Identity): CallerUser {
  return {
    id: identity.userId,
    ...(identity.email === undefined ? {} : { email: identity.email }),
    ...(identity.name === undefined ? {} : { name: identity.name }),
    ...(identity.picture === undefined ? {} : { picture: identity.picture }),
  };
}

/** An error's name and message: never request data, so never a secret. */
function errorName(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}
