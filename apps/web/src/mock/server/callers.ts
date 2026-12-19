import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import type { TierName } from '@clipboard/config';
import { deviceIdFromSecret, fromBase64Url } from '@clipboard/crypto';
import {
  AccessError_Reason,
  AccessErrorSchema,
  DeviceError_Reason,
  DeviceErrorSchema,
} from '@clipboard/proto-gen';
import type { LoginUser } from '../../client/login';
import { tierOf } from './limits';
import type { ServerState } from './state';

/*
 * Who is calling, from the request headers only, never from a request field
 * (docs/devices.md, "Every call"). Error messages are fixed text: they never
 * hold the secret or a token.
 */

export const DEVICE_SECRET_HEADER = 'x-device-secret';
/** The mock's stand-in for the public IP the real API sees. */
export const IP_HEADER = 'x-mock-ip';
export const DEFAULT_IP = '203.0.113.1';

const SECRET_BYTES = 32;

export interface Caller {
  deviceId: string;
  user: LoginUser | null;
  ip: string;
  tier: TierName;
}

/**
 * Runs first on every RPC: counts the call under its proto method name, then
 * refuses it while the network is blocked, before any other check.
 */
export function guard(state: ServerState): Interceptor {
  return (next) => async (req) => {
    const method = req.method.name;
    state.calls.set(method, (state.calls.get(method) ?? 0) + 1);
    if (state.opts.blocked) {
      throw new ConnectError(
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
    return await next(req);
  };
}

function decodeSecret(value: string | null): Uint8Array | undefined {
  if (value === null) {
    return undefined;
  }
  try {
    const bytes = fromBase64Url(value);
    return bytes.length === SECRET_BYTES ? bytes : undefined;
  } catch {
    return undefined;
  }
}

/** The calling device, its user and its IP. */
export async function callerOf(
  state: ServerState,
  header: Headers,
): Promise<Caller> {
  const secret = decodeSecret(header.get(DEVICE_SECRET_HEADER));
  if (secret === undefined) {
    throw new ConnectError(
      'Missing or malformed device secret.',
      Code.Unauthenticated,
      undefined,
      [
        {
          desc: DeviceErrorSchema,
          value: { reason: DeviceError_Reason.DEVICE_SECRET_INVALID },
        },
      ],
    );
  }
  const deviceId = await deviceIdFromSecret(secret);
  const user = userOf(state, header.get('authorization'));
  const ip = header.get(IP_HEADER) ?? DEFAULT_IP;
  return { deviceId, user, ip, tier: tierOf(user) };
}

// A bare unauthenticated is about the login token (docs/devices.md).
function userOf(
  state: ServerState,
  authorization: string | null,
): LoginUser | null {
  if (authorization === null) {
    return null;
  }
  const match = /^Bearer (.+)$/.exec(authorization);
  const user = match?.[1] === undefined ? undefined : state.users.get(match[1]);
  if (user === undefined) {
    throw new ConnectError('Invalid login token.', Code.Unauthenticated);
  }
  return user;
}
