import { create, toBinary } from '@bufbuild/protobuf';
import {
  Code,
  ConnectError,
  createClient,
  createContextValues,
  createRouterTransport,
  type Interceptor,
} from '@connectrpc/connect';
import { toBase64Url } from '@clipboard/crypto';
import {
  AccessError_Reason,
  AccessErrorSchema,
  DeviceError_Reason,
  DeviceErrorSchema,
  PublicDeviceService,
  PublicStreamService,
  UpdatePresenceResponseSchema,
} from '@clipboard/proto-gen';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { accessReasonOf, createAccessGate } from './access';
import {
  clientInterceptors,
  createHttpTransport,
  WITHOUT_LOGIN,
} from './transport';

const SECRET = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const SECRET_HEADER = toBase64Url(SECRET);

function accessError(reason: AccessError_Reason): ConnectError {
  return new ConnectError('refused', Code.PermissionDenied, undefined, [
    { desc: AccessErrorSchema, value: { reason } },
  ]);
}

/**
 * A router transport with the engine's interceptors in front of
 * PublicDeviceService.UpdatePresence (unary) and PublicStreamService.Subscribe
 * (server streaming). The handlers record what the server saw and fail the way
 * the test says.
 */
function setup(
  opts: {
    token?: () => Promise<string | null>;
    failWith?: () => unknown;
    streamFailWith?: () => unknown;
    streamFirst?: boolean;
    /** Keeps the stream open, after any first event, until the call is cancelled. */
    streamHold?: boolean;
  } = {},
) {
  const requestHeaders: Headers[] = [];
  const subscribeHeaders: Headers[] = [];
  // What the Subscribe handler saw happen to its stream: the call was
  // cancelled (its signal aborted), it is waiting for that, it finished.
  const server = { cancelled: false, holding: false, streamClosed: false };
  const gate = createAccessGate();
  const onBlocked = vi.fn();
  gate.onBlocked(onBlocked);
  const onLoginRequired = vi.fn();
  const onDeviceRefused = vi.fn();
  const onLoginRefused = vi.fn();
  const token = vi.fn(opts.token ?? (async () => null));
  const secret = vi.fn(() => SECRET);
  const interceptors = clientInterceptors({
    secret,
    token,
    gate,
    onLoginRequired,
    onDeviceRefused,
    onLoginRefused,
  });
  const transport = createRouterTransport(
    ({ service }) => {
      service(PublicDeviceService, {
        updatePresence(_req, ctx) {
          requestHeaders.push(ctx.requestHeader);
          const failure = opts.failWith?.();
          if (failure !== undefined) {
            throw failure;
          }
          return {};
        },
      });
      service(PublicStreamService, {
        async *subscribe(_req, ctx) {
          subscribeHeaders.push(ctx.requestHeader);
          ctx.signal.addEventListener('abort', () => {
            server.cancelled = true;
          });
          try {
            if (opts.streamFirst) {
              yield { event: { case: 'heartbeat', value: {} } };
            }
            if (opts.streamHold) {
              server.holding = true;
              await untilAborted(ctx.signal);
            }
            const failure = opts.streamFailWith?.();
            if (failure !== undefined) {
              throw failure;
            }
          } finally {
            server.streamClosed = true;
          }
        },
      });
    },
    { transport: { interceptors } },
  );
  return {
    device: createClient(PublicDeviceService, transport),
    stream: createClient(PublicStreamService, transport),
    requestHeaders,
    subscribeHeaders,
    server,
    gate,
    onBlocked,
    onLoginRequired,
    onDeviceRefused,
    onLoginRefused,
    token,
    secret,
  };
}

function deviceError(code: Code, reason: DeviceError_Reason): ConnectError {
  return new ConnectError('refused', code, undefined, [
    { desc: DeviceErrorSchema, value: { reason } },
  ]);
}

// Resolves when `signal` aborts: the handler's way to wait for the client to
// cancel without ever ending the stream by itself.
function untilAborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
    } else {
      signal.addEventListener('abort', () => resolve(), { once: true });
    }
  });
}

async function failureOf(call: Promise<unknown>): Promise<ConnectError> {
  try {
    await call;
  } catch (err) {
    return ConnectError.from(err);
  }
  throw new Error('the call was expected to fail');
}

async function drain(source: AsyncIterable<unknown>): Promise<unknown[]> {
  const seen: unknown[] = [];
  for await (const item of source) {
    seen.push(item);
  }
  return seen;
}

describe('clientInterceptors headers', () => {
  test('send the device secret, base64url, on every call', async () => {
    const t = setup();
    await t.device.updatePresence({});
    await t.device.updatePresence({});
    await drain(t.stream.subscribe({}));
    expect(t.requestHeaders.map((h) => h.get('x-device-secret'))).toEqual([
      SECRET_HEADER,
      SECRET_HEADER,
    ]);
    expect(t.subscribeHeaders.map((h) => h.get('x-device-secret'))).toEqual([
      SECRET_HEADER,
    ]);
  });

  test('send Authorization: Bearer only when token() gives a token', async () => {
    let current: string | null = null;
    const t = setup({ token: async () => current });
    await t.device.updatePresence({});
    current = 't';
    await t.device.updatePresence({});
    current = null;
    await t.device.updatePresence({});
    expect(t.requestHeaders.map((h) => h.get('authorization'))).toEqual([
      null,
      'Bearer t',
      null,
    ]);
    expect(t.token).toHaveBeenCalledTimes(3);
  });

  test('a call that sets WITHOUT_LOGIN goes with the secret and no token', async () => {
    const t = setup({ token: async () => 't' });
    await t.device.updatePresence(
      {},
      { contextValues: createContextValues().set(WITHOUT_LOGIN, true) },
    );
    expect(t.requestHeaders[0]?.get('authorization')).toBeNull();
    expect(t.requestHeaders[0]?.get('x-device-secret')).toBe(SECRET_HEADER);
    expect(t.token).not.toHaveBeenCalled();
  });

  test('a failing token() fails the call before it reaches the server', async () => {
    const boom = new Error('no token');
    const t = setup({
      token: async () => {
        throw boom;
      },
    });
    const err = await failureOf(t.device.updatePresence({}));
    expect(err.rawMessage).toBe('no token');
    expect(t.requestHeaders).toHaveLength(0);
  });
});

describe('clientInterceptors access errors', () => {
  test('REASON_IP_BLOCKED blocks the gate and every later call fails fast', async () => {
    const t = setup({
      failWith: () => accessError(AccessError_Reason.IP_BLOCKED),
    });
    expect(t.gate.blocked).toBe(false);

    const first = await failureOf(t.device.updatePresence({}));
    expect(first.code).toBe(Code.PermissionDenied);
    expect(accessReasonOf(first)).toBe(AccessError_Reason.IP_BLOCKED);
    expect(t.gate.blocked).toBe(true);
    expect(t.onBlocked).toHaveBeenCalledTimes(1);
    expect(t.requestHeaders).toHaveLength(1);

    const tokenCalls = t.token.mock.calls.length;
    const second = await failureOf(t.device.updatePresence({}));
    expect(second.code).toBe(Code.PermissionDenied);
    expect(accessReasonOf(second)).toBe(AccessError_Reason.IP_BLOCKED);
    // It never reached the server, and never asked for a token either.
    expect(t.requestHeaders).toHaveLength(1);
    expect(t.token).toHaveBeenCalledTimes(tokenCalls);
    // The error leaks neither the secret nor any key material.
    expect(second.message).not.toContain(SECRET_HEADER);

    const third = await failureOf(drain(t.stream.subscribe({})));
    expect(third.code).toBe(Code.PermissionDenied);
    expect(t.subscribeHeaders).toHaveLength(0);
    expect(t.onBlocked).toHaveBeenCalledTimes(1);
  });

  test('REASON_LOGIN_REQUIRED calls onLoginRequired once per error and rethrows', async () => {
    const t = setup({
      failWith: () => accessError(AccessError_Reason.LOGIN_REQUIRED),
    });
    const first = await failureOf(t.device.updatePresence({}));
    expect(first.code).toBe(Code.PermissionDenied);
    expect(accessReasonOf(first)).toBe(AccessError_Reason.LOGIN_REQUIRED);
    expect(t.onLoginRequired).toHaveBeenCalledTimes(1);
    // Anonymous sharing being off does not block the network.
    expect(t.gate.blocked).toBe(false);
    expect(t.onBlocked).not.toHaveBeenCalled();

    await failureOf(t.device.updatePresence({}));
    expect(t.onLoginRequired).toHaveBeenCalledTimes(2);
    expect(t.requestHeaders).toHaveLength(2);
  });

  test('an error without an AccessError passes through', async () => {
    for (const failure of [
      new ConnectError('boom', Code.Internal),
      new ConnectError('nope', Code.PermissionDenied),
      new ConnectError('other', Code.PermissionDenied, undefined, [
        {
          desc: DeviceErrorSchema,
          value: { reason: DeviceError_Reason.REGISTERED_TO_ANOTHER_USER },
        },
      ]),
    ]) {
      const t = setup({ failWith: () => failure });
      const err = await failureOf(t.device.updatePresence({}));
      expect(err.code).toBe(failure.code);
      expect(err.rawMessage).toBe(failure.rawMessage);
      expect(accessReasonOf(err)).toBeUndefined();
      expect(t.gate.blocked).toBe(false);
      expect(t.onLoginRequired).not.toHaveBeenCalled();
      expect(t.onBlocked).not.toHaveBeenCalled();
    }
  });

  test('the same error object comes back when there is no AccessError', async () => {
    const gate = createAccessGate();
    const onLoginRequired = vi.fn();
    const [access] = clientInterceptors({
      secret: () => SECRET,
      token: async () => null,
      gate,
      onLoginRequired,
      onDeviceRefused: () => {},
      onLoginRefused: () => {},
    });
    const req = { stream: false, header: new Headers() } as Parameters<
      ReturnType<Interceptor>
    >[0];
    for (const failure of [
      new ConnectError('boom', Code.Internal),
      new TypeError('Failed to fetch'),
      'a string',
    ]) {
      const chain = access!(() => Promise.reject(failure));
      await expect(chain(req)).rejects.toBe(failure);
    }
    expect(gate.blocked).toBe(false);
    expect(onLoginRequired).not.toHaveBeenCalled();
  });

  test('an AccessError error comes back as the same object too', async () => {
    const gate = createAccessGate();
    const onLoginRequired = vi.fn();
    const [access] = clientInterceptors({
      secret: () => SECRET,
      token: async () => null,
      gate,
      onLoginRequired,
      onDeviceRefused: () => {},
      onLoginRefused: () => {},
    });
    const req = { stream: false, header: new Headers() } as Parameters<
      ReturnType<Interceptor>
    >[0];
    const failure = accessError(AccessError_Reason.LOGIN_REQUIRED);
    await expect(access!(() => Promise.reject(failure))(req)).rejects.toBe(
      failure,
    );
    expect(onLoginRequired).toHaveBeenCalledTimes(1);
  });
});

describe('a call that refuses the device itself', () => {
  test.each([
    [Code.Unauthenticated, DeviceError_Reason.DEVICE_SECRET_INVALID],
    [Code.PermissionDenied, DeviceError_Reason.REGISTERED_TO_ANOTHER_USER],
    [Code.FailedPrecondition, DeviceError_Reason.SIGNING_KEY_CHANGED],
  ])(
    '%s with DeviceError %s calls onDeviceRefused with the secret it was sent with, and rethrows',
    async (code, reason) => {
      const t = setup({ failWith: () => deviceError(code, reason) });
      const err = await failureOf(t.device.updatePresence({}));
      expect(err.code).toBe(code);
      expect(t.onDeviceRefused).toHaveBeenCalledTimes(1);
      expect(t.onDeviceRefused).toHaveBeenCalledWith(SECRET);
      expect(t.gate.blocked).toBe(false);
    },
  );

  test('a refusal that ends a stream is told too', async () => {
    const t = setup({
      streamFirst: true,
      streamFailWith: () =>
        deviceError(
          Code.PermissionDenied,
          DeviceError_Reason.REGISTERED_TO_ANOTHER_USER,
        ),
    });
    await failureOf(drain(t.stream.subscribe({})));
    expect(t.onDeviceRefused).toHaveBeenCalledWith(SECRET);
  });

  test('the secret told is the one the call went with, even if the device changed since', async () => {
    const t = setup({
      failWith: () => {
        // Another tab made a new device while the call was on its way.
        t.secret.mockReturnValue(new Uint8Array(32));
        return deviceError(
          Code.Unauthenticated,
          DeviceError_Reason.DEVICE_SECRET_INVALID,
        );
      },
    });
    await failureOf(t.device.updatePresence({}));
    expect(t.onDeviceRefused).toHaveBeenCalledWith(SECRET);
  });

  test('other DeviceErrors, and a bare unauthenticated, are not refusals of the device', async () => {
    for (const failure of [
      deviceError(Code.ResourceExhausted, DeviceError_Reason.DEVICE_LIMIT),
      new ConnectError('Invalid login token.', Code.Unauthenticated),
    ]) {
      const t = setup({ failWith: () => failure });
      await failureOf(t.device.updatePresence({}));
      expect(t.onDeviceRefused).not.toHaveBeenCalled();
    }
  });
});

describe('a call that refuses the login token', () => {
  const refused = () =>
    new ConnectError('Invalid login token.', Code.Unauthenticated);

  test('a bare unauthenticated to a call sent with a token calls onLoginRefused, and rethrows', async () => {
    const t = setup({ token: async () => 't', failWith: refused });
    const err = await failureOf(t.device.updatePresence({}));
    expect(err.code).toBe(Code.Unauthenticated);
    expect(t.onLoginRefused).toHaveBeenCalledTimes(1);
    expect(t.onDeviceRefused).not.toHaveBeenCalled();
    expect(t.gate.blocked).toBe(false);
  });

  test('one that ends a stream is told too', async () => {
    const t = setup({
      token: async () => 't',
      streamFirst: true,
      streamFailWith: refused,
    });
    await failureOf(drain(t.stream.subscribe({})));
    expect(t.onLoginRefused).toHaveBeenCalledTimes(1);
  });

  test('not when the call went without a token, nor for a refused device secret or another code', async () => {
    const cases: { token: string | null; failure: () => ConnectError }[] = [
      { token: null, failure: refused },
      {
        token: 't',
        failure: () =>
          deviceError(
            Code.Unauthenticated,
            DeviceError_Reason.DEVICE_SECRET_INVALID,
          ),
      },
      {
        token: 't',
        failure: () => new ConnectError('denied', Code.PermissionDenied),
      },
    ];
    for (const c of cases) {
      const t = setup({ token: async () => c.token, failWith: c.failure });
      await failureOf(t.device.updatePresence({}));
      expect(t.onLoginRefused).not.toHaveBeenCalled();
    }
  });
});

describe('clientInterceptors server streaming', () => {
  test('an AccessError that ends the stream is classified', async () => {
    const t = setup({
      streamFailWith: () => accessError(AccessError_Reason.IP_BLOCKED),
    });
    const err = await failureOf(drain(t.stream.subscribe({})));
    expect(accessReasonOf(err)).toBe(AccessError_Reason.IP_BLOCKED);
    expect(t.gate.blocked).toBe(true);
    expect(t.onBlocked).toHaveBeenCalledTimes(1);

    // The next open is gated, so a reconnect never reaches the server.
    const again = await failureOf(drain(t.stream.subscribe({})));
    expect(again.code).toBe(Code.PermissionDenied);
    expect(t.subscribeHeaders).toHaveLength(1);
    expect(t.onBlocked).toHaveBeenCalledTimes(1);
  });

  test('an AccessError after some events is classified, and the events arrive', async () => {
    const t = setup({
      streamFirst: true,
      streamFailWith: () => accessError(AccessError_Reason.LOGIN_REQUIRED),
    });
    const seen: unknown[] = [];
    const err = await failureOf(
      (async () => {
        for await (const event of t.stream.subscribe({})) {
          seen.push(event);
        }
      })(),
    );
    expect(seen).toHaveLength(1);
    expect(accessReasonOf(err)).toBe(AccessError_Reason.LOGIN_REQUIRED);
    expect(t.onLoginRequired).toHaveBeenCalledTimes(1);
    expect(t.gate.blocked).toBe(false);
  });

  test('other stream errors and normal ends pass through', async () => {
    const failing = setup({
      streamFirst: true,
      streamFailWith: () => new ConnectError('gone', Code.Unavailable),
    });
    const err = await failureOf(drain(failing.stream.subscribe({})));
    expect(err.code).toBe(Code.Unavailable);
    expect(err.rawMessage).toBe('gone');
    expect(failing.onLoginRequired).not.toHaveBeenCalled();
    expect(failing.gate.blocked).toBe(false);

    const ending = setup({ streamFirst: true });
    expect(await drain(ending.stream.subscribe({}))).toHaveLength(1);
  });

  // The router runs the handler as the client reads: a handler that has
  // yielded is parked until the next read, so it only reaches `finally` when a
  // read is pending. What it always sees is its call's signal aborting, which
  // is what a real server sees when the client goes away.
  test('a caller that stops reading early cancels the underlying stream', async () => {
    const t = setup({ streamFirst: true, streamHold: true });
    let seen = 0;
    for await (const _event of t.stream.subscribe({})) {
      seen++;
      // Still open: the handler has not been told anything yet.
      expect(t.server.cancelled).toBe(false);
      break;
    }
    expect(seen).toBe(1);
    await vi.waitFor(() => expect(t.server.cancelled).toBe(true));
    expect(t.gate.blocked).toBe(false);
    expect(t.onLoginRequired).not.toHaveBeenCalled();
  });

  test('aborting the call mid-stream ends it as cancelled and closes the underlying stream', async () => {
    const t = setup({ streamFirst: true, streamHold: true });
    const controller = new AbortController();
    const events = t.stream
      .subscribe({}, { signal: controller.signal })
      [Symbol.asyncIterator]();
    expect((await events.next()).done).toBe(false);

    // A read is pending, so the handler is waiting for the call to end.
    const pending = failureOf(events.next());
    await vi.waitFor(() => expect(t.server.holding).toBe(true));
    expect(t.server.cancelled).toBe(false);
    expect(t.server.streamClosed).toBe(false);

    controller.abort();
    expect((await pending).code).toBe(Code.Canceled);
    await vi.waitFor(() => expect(t.server.streamClosed).toBe(true));
    expect(t.server.cancelled).toBe(true);
    // A cancel is not an access error.
    expect(t.gate.blocked).toBe(false);
    expect(t.onLoginRequired).not.toHaveBeenCalled();
  });
});

describe('createHttpTransport', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubFetch() {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(
          toBinary(
            UpdatePresenceResponseSchema,
            create(UpdatePresenceResponseSchema),
          ),
          {
            status: 200,
            headers: { 'content-type': 'application/proto' },
          },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  test('speaks the binary Connect protocol and runs the interceptors', async () => {
    const fetchMock = stubFetch();
    const interceptors = clientInterceptors({
      secret: () => SECRET,
      token: async () => 't',
      gate: createAccessGate(),
      onLoginRequired: () => {},
      onDeviceRefused: () => {},
      onLoginRefused: () => {},
    });
    const client = createClient(
      PublicDeviceService,
      createHttpTransport('https://api.example.test', interceptors),
    );
    await client.updatePresence({});

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(
      'https://api.example.test/clipboard.device.v1.PublicDeviceService/UpdatePresence',
    );
    const headers = new Headers(init?.headers);
    expect(headers.get('content-type')).toBe('application/proto');
    expect(headers.get('x-device-secret')).toBe(SECRET_HEADER);
    expect(headers.get('authorization')).toBe('Bearer t');
    expect(init?.keepalive).toBeUndefined();
  });

  test('keepalive adds keepalive: true to every request', async () => {
    const fetchMock = stubFetch();
    const client = createClient(
      PublicDeviceService,
      createHttpTransport('https://api.example.test', [], {
        keepalive: true,
      }),
    );
    await client.updatePresence({});
    expect(fetchMock.mock.calls[0]![1]?.keepalive).toBe(true);
  });

  test('keepalive: false is the same as leaving it out', async () => {
    const fetchMock = stubFetch();
    const client = createClient(
      PublicDeviceService,
      createHttpTransport('https://api.example.test', [], {
        keepalive: false,
      }),
    );
    await client.updatePresence({});
    expect(fetchMock.mock.calls[0]![1]?.keepalive).toBeUndefined();
  });

  test('looks up fetch when a call is made, not when the transport is made', async () => {
    const transport = createHttpTransport('https://api.example.test', []);
    const fetchMock = stubFetch();
    await createClient(PublicDeviceService, transport).updatePresence({});
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
