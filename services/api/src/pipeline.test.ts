import { toBase64Url } from '@clipboard/crypto';
import {
  AccessError_Reason,
  AccessErrorSchema,
  AuthDeviceService,
  DeviceError_Reason,
  DeviceErrorSchema,
  PublicDeviceService,
  PublicStreamService,
  Tier,
} from '@clipboard/proto-gen';
import { Code, ConnectError } from '@connectrpc/connect';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, test } from 'vitest';
import type { IdentityVerifier } from './auth/identity';
import { memoryDatabase } from './db/memory';
import { deviceError } from './errors';
import type { CallerCheck } from './pipeline';
import { flexibleRateLimiter, type RateLimiter } from './stores/rateLimiter';
import type { UserStore } from './stores/users';
import {
  startTestApi,
  TEST_IP_HEADER,
  type TestApi,
  type TestApiOptions,
  testVerifier,
} from './testing/harness';
import { REQUEST_MAX_SIZE } from '@clipboard/config';
import { loadServerConfig } from '@clipboard/config/server';

/*
 * The per-call pipeline (design: "The per-call pipeline"), over real HTTP:
 * IP, blocked IPs, device, per-IP limit, login, per-user limit, user and
 * tier, in that order. Refused calls cost no I/O they don't need.
 */

const vector = (
  JSON.parse(
    readFileSync(
      new URL('../../../packages/crypto/vectors/v1.json', import.meta.url),
      'utf8',
    ),
  ) as { deviceId: { secretHex: string; id: string }[] }
).deviceId[0]!;
const SECRET = toBase64Url(
  Uint8Array.from(Buffer.from(vector.secretHex, 'hex')),
);
const DEVICE_ID = vector.id;

const IP = '203.0.113.7';

let api: TestApi | undefined;
afterEach(async () => {
  await api?.close();
  api = undefined;
});

async function start(options: TestApiOptions = {}): Promise<TestApi> {
  api = await startTestApi(options);
  return api;
}

function headers(extra: Record<string, string> = {}): Record<string, string> {
  return { 'x-device-secret': SECRET, [TEST_IP_HEADER]: IP, ...extra };
}

async function refusal(call: Promise<unknown>): Promise<ConnectError> {
  try {
    await call;
  } catch (err) {
    return ConnectError.from(err);
  }
  throw new Error('expected the call to be refused');
}

/** A RateLimiter that counts its calls, over the memory one. */
function countingLimiter(env: Record<string, string> = {}) {
  const { config } = loadServerConfig(env);
  const inner = flexibleRateLimiter(config.rateLimits, 'memory');
  const calls: string[] = [];
  const limiter: RateLimiter = {
    consume(limit, subject, amount) {
      calls.push(`${limit}:${subject}`);
      return inner.consume(limit, subject, amount);
    },
  };
  return { limiter, calls };
}

/** A verifier that counts its calls, over the test one. */
function countingVerifier() {
  let calls = 0;
  const verifier: IdentityVerifier = {
    verify(h) {
      calls++;
      return testVerifier.verify(h);
    },
  };
  return { verifier, calls: () => calls };
}

function countingUsers() {
  const inner = memoryDatabase().users;
  const calls: string[] = [];
  const users: UserStore = {
    getOrCreate(userId, tier) {
      calls.push(userId);
      return inner.getOrCreate(userId, tier);
    },
  };
  return { users, calls };
}

const subscribeOnce = async (a: TestApi, h: Record<string, string>) => {
  for await (const _ of a.client(PublicStreamService, h).subscribe({})) {
    break;
  }
};

describe('blocked IPs', () => {
  test('refused on unary calls before any limit or login', async () => {
    const limiter = countingLimiter();
    const verifier = countingVerifier();
    const a = await start({
      env: { BLOCKED_IPS: '203.0.113.0/24' },
      rateLimiter: limiter.limiter,
      verifier: verifier.verifier,
    });
    const err = await refusal(
      a
        .client(
          PublicDeviceService,
          headers({ authorization: 'Bearer user:u1' }),
        )
        .updatePresence({}),
    );
    expect(err.code).toBe(Code.PermissionDenied);
    expect(err.findDetails(AccessErrorSchema)[0]?.reason).toBe(
      AccessError_Reason.IP_BLOCKED,
    );
    expect(limiter.calls).toEqual([]);
    expect(verifier.calls()).toBe(0);
  });

  test('refused on the stream the same way', async () => {
    const a = await start({ env: { BLOCKED_IPS: IP } });
    const err = await refusal(subscribeOnce(a, headers()));
    expect(err.code).toBe(Code.PermissionDenied);
    expect(err.findDetails(AccessErrorSchema)[0]?.reason).toBe(
      AccessError_Reason.IP_BLOCKED,
    );
  });

  test('checked before the device secret', async () => {
    const a = await start({ env: { BLOCKED_IPS: IP } });
    const err = await refusal(
      a
        .client(PublicDeviceService, { [TEST_IP_HEADER]: IP })
        .updatePresence({}),
    );
    expect(err.code).toBe(Code.PermissionDenied);
  });
});

describe('device secret', () => {
  test.each([
    ['missing', {}],
    ['malformed', { 'x-device-secret': 'not a secret' }],
    ['padded', { 'x-device-secret': `${SECRET}=` }],
  ])('%s: refused before any limit', async (_, secret) => {
    const limiter = countingLimiter();
    const a = await start({ rateLimiter: limiter.limiter });
    const err = await refusal(
      a
        .client(PublicDeviceService, { [TEST_IP_HEADER]: IP, ...secret })
        .updatePresence({}),
    );
    expect(err.code).toBe(Code.Unauthenticated);
    expect(err.findDetails(DeviceErrorSchema)[0]?.reason).toBe(
      DeviceError_Reason.DEVICE_SECRET_INVALID,
    );
    expect(limiter.calls).toEqual([]);
  });
});

describe('anonymous public calls', () => {
  test('the caller: anonymous, its device, IP and group; no database', async () => {
    const users = countingUsers();
    const a = await start({ users: users.users });
    await a.client(PublicDeviceService, headers()).updatePresence({});
    expect(a.callers).toEqual([
      {
        tier: 'anonymous',
        device: { id: DEVICE_ID },
        clientIp: IP,
        ipGroup: IP,
      },
    ]);
    expect(users.calls).toEqual([]);
  });

  test('the stream gets the same caller', async () => {
    const a = await start();
    await subscribeOnce(a, headers());
    expect(a.callers[0]?.device.id).toBe(DEVICE_ID);
  });

  test('without the trusted header: the socket address', async () => {
    const a = await start();
    await a
      .client(PublicDeviceService, { 'x-device-secret': SECRET })
      .updatePresence({});
    expect(a.callers[0]?.clientIp).toBe('127.0.0.1');
  });
});

describe('per-IP limit on public calls', () => {
  test('the 4th call over 3/1m is a bare resource_exhausted', async () => {
    const a = await start({ env: { RATE_LIMIT_PUBLIC_PER_IP: '3/1m' } });
    const client = a.client(PublicDeviceService, headers());
    for (let i = 0; i < 3; i++) {
      await client.updatePresence({});
    }
    const err = await refusal(client.updatePresence({}));
    expect(err.code).toBe(Code.ResourceExhausted);
    expect(err.details).toEqual([]);
  });

  test('IPv6 addresses in one /64 share the count', async () => {
    const a = await start({ env: { RATE_LIMIT_PUBLIC_PER_IP: '1/1m' } });
    const ip = (address: string) =>
      a.client(PublicDeviceService, headers({ [TEST_IP_HEADER]: address }));
    await ip('2001:db8:1:2::1').updatePresence({});
    const err = await refusal(ip('2001:db8:1:2::ffff').updatePresence({}));
    expect(err.code).toBe(Code.ResourceExhausted);
    await ip('2001:db8:1:3::1').updatePresence({});
    expect(a.callers.map((c) => c.ipGroup)).toEqual([
      '2001:db8:1:2::/64',
      '2001:db8:1:3::/64',
    ]);
  });

  test('RATE_LIMIT_ENABLED=false: no limit', async () => {
    const a = await start({
      env: { RATE_LIMIT_PUBLIC_PER_IP: '1/1m', RATE_LIMIT_ENABLED: 'false' },
    });
    const client = a.client(PublicDeviceService, headers());
    for (let i = 0; i < 3; i++) {
      await client.updatePresence({});
    }
    expect(a.callers).toHaveLength(3);
  });

  test('a failing limit store: unavailable', async () => {
    const a = await start({
      rateLimiter: {
        consume: () => Promise.reject(new Error('redis down')),
      },
    });
    const err = await refusal(
      a.client(PublicDeviceService, headers()).updatePresence({}),
    );
    expect(err.code).toBe(Code.Unavailable);
  });
});

describe('login on public calls', () => {
  test('a bad token is a bare unauthenticated, not anonymous', async () => {
    const a = await start();
    const err = await refusal(
      a
        .client(PublicDeviceService, headers({ authorization: 'Bearer nope' }))
        .updatePresence({}),
    );
    expect(err.code).toBe(Code.Unauthenticated);
    expect(err.details).toEqual([]);
  });

  test('a login service failure: unavailable', async () => {
    const a = await start();
    const err = await refusal(
      a
        .client(PublicDeviceService, headers({ authorization: 'Bearer down' }))
        .updatePresence({}),
    );
    expect(err.code).toBe(Code.Unavailable);
  });

  test('signed in: the user with DEFAULT_TIER, made once', async () => {
    const users = countingUsers();
    const a = await start({ users: users.users });
    const client = a.client(
      PublicDeviceService,
      headers({ authorization: 'Bearer user:u1' }),
    );
    await client.updatePresence({});
    expect(a.callers[0]).toEqual({
      user: { id: 'u1' },
      tier: 'free',
      device: { id: DEVICE_ID },
      clientIp: IP,
      ipGroup: IP,
    });
    expect(users.calls).toEqual(['u1']);
  });

  test('a stored paid tier is used', async () => {
    const db = memoryDatabase();
    await db.users.getOrCreate('u2', Tier.PAID);
    const a = await start({ users: db.users });
    await a
      .client(PublicDeviceService, headers({ authorization: 'Bearer user:u2' }))
      .updatePresence({});
    expect(a.callers[0]?.tier).toBe('paid');
  });

  test('a failing user store: unavailable', async () => {
    const a = await start({
      users: { getOrCreate: () => Promise.reject(new Error('db down')) },
    });
    const err = await refusal(
      a
        .client(
          PublicDeviceService,
          headers({ authorization: 'Bearer user:u1' }),
        )
        .updatePresence({}),
    );
    expect(err.code).toBe(Code.Unavailable);
  });
});

describe('authenticated calls', () => {
  test('without a login: a bare unauthenticated, not counted', async () => {
    const limiter = countingLimiter();
    const a = await start({ rateLimiter: limiter.limiter });
    const err = await refusal(
      a.client(AuthDeviceService, headers()).getDevices({}),
    );
    expect(err.code).toBe(Code.Unauthenticated);
    expect(err.details).toEqual([]);
    expect(limiter.calls).toEqual([]);
  });

  test('counted per user, not per IP', async () => {
    const limiter = countingLimiter({
      RATE_LIMIT_AUTH_PER_USER: '2/1m',
      RATE_LIMIT_PUBLIC_PER_IP: '1/1m',
    });
    const a = await start({ rateLimiter: limiter.limiter });
    const client = a.client(
      AuthDeviceService,
      headers({ authorization: 'Bearer user:u1' }),
    );
    await client.getDevices({});
    await client.getDevices({});
    const err = await refusal(client.getDevices({}));
    expect(err.code).toBe(Code.ResourceExhausted);
    expect(limiter.calls).toEqual([
      'authPerUser:u1',
      'authPerUser:u1',
      'authPerUser:u1',
    ]);
    expect(a.callers[0]).toMatchObject({ user: { id: 'u1' }, tier: 'free' });
  });

  test('a signed-in public call is counted per IP, not per user', async () => {
    const limiter = countingLimiter();
    const a = await start({ rateLimiter: limiter.limiter });
    await a
      .client(PublicDeviceService, headers({ authorization: 'Bearer user:u1' }))
      .updatePresence({});
    expect(limiter.calls).toEqual([`publicPerIp:${IP}`]);
  });
});

describe('login off', () => {
  test('authenticated services are not mounted', async () => {
    const a = await start({ verifier: null });
    const err = await refusal(
      a
        .client(AuthDeviceService, headers({ authorization: 'Bearer user:u1' }))
        .getDevices({}),
    );
    expect(err.code).toBe(Code.Unimplemented);
  });

  test('credentials on a public call are ignored: anonymous', async () => {
    const a = await start({ verifier: null });
    await a
      .client(PublicDeviceService, headers({ authorization: 'Bearer nope' }))
      .updatePresence({});
    expect(a.callers[0]?.tier).toBe('anonymous');
    expect(a.callers[0]?.user).toBeUndefined();
  });
});

describe('caller checks (CB-6 hook)', () => {
  const registeredElsewhere: CallerCheck = async (caller) => {
    if (caller.user?.id === 'u2') {
      throw deviceError(
        Code.PermissionDenied,
        DeviceError_Reason.REGISTERED_TO_ANOTHER_USER,
        'This device is registered to another account.',
      );
    }
  };

  test('run for signed-in callers only', async () => {
    const seen: string[] = [];
    const record: CallerCheck = async (caller) => {
      seen.push(caller.user?.id ?? 'anonymous');
    };
    const a = await start({ checks: [record, registeredElsewhere] });
    await a.client(PublicDeviceService, headers()).updatePresence({});
    await a
      .client(PublicDeviceService, headers({ authorization: 'Bearer user:u1' }))
      .updatePresence({});
    const err = await refusal(
      a
        .client(
          PublicDeviceService,
          headers({ authorization: 'Bearer user:u2' }),
        )
        .updatePresence({}),
    );
    expect(seen).toEqual(['u1', 'u2']);
    expect(err.code).toBe(Code.PermissionDenied);
    expect(err.findDetails(DeviceErrorSchema)[0]?.reason).toBe(
      DeviceError_Reason.REGISTERED_TO_ANOTHER_USER,
    );
  });
});

describe('request bodies', () => {
  const PATH = '/clipboard.device.v1.PublicDeviceService/UpdatePresence';

  /** A Connect JSON call with a gzip body inflating to `size` bytes of junk. */
  async function gzipBomb(
    a: TestApi,
    size: number,
    extra: Record<string, string>,
  ) {
    const res = await fetch(`${a.url}${PATH}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-encoding': 'gzip',
        ...extra,
      },
      body: gzipSync(Buffer.alloc(size, 0x20)),
    });
    return ((await res.json()) as { code?: string }).code;
  }

  test('a refused caller is refused before its body is read', async () => {
    const a = await start({ env: { BLOCKED_IPS: IP } });
    expect(await gzipBomb(a, 20 * 1024 ** 2, headers())).toBe(
      'permission_denied',
    );
  });

  test('a bad device secret is refused before the body is read', async () => {
    const a = await start();
    expect(await gzipBomb(a, 20 * 1024 ** 2, { [TEST_IP_HEADER]: IP })).toBe(
      'unauthenticated',
    );
  });

  test('a body over REQUEST_MAX_SIZE once inflated is refused', async () => {
    const a = await start();
    expect(await gzipBomb(a, REQUEST_MAX_SIZE + 1, headers())).toBe(
      'resource_exhausted',
    );
  });
});
