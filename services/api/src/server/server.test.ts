import { loadServerConfig } from '@clipboard/config/server';
import { createRouterTransport } from '@connectrpc/connect';
import { AuthDeviceService, PublicDeviceService } from '@clipboard/proto-gen';
import { connect } from 'node:net';
import { afterEach, describe, expect, test } from 'vitest';
import { callHeaders, newDevice } from '../testing/callers';
import { startTestApi, type TestApi } from '../testing/harness';
import { flexibleRateLimiter, type RateLimiter } from '../stores/rateLimiter';
import { registerServices } from './routes';

/*
 * CORS (exact origins from CORS_ORIGINS, the device secret header allowed),
 * the trusted proxy's secret (TRUSTED_PROXY_SECRET), GET /health and service
 * registration by name.
 */

let api: TestApi | undefined;
afterEach(async () => {
  await api?.close();
  api = undefined;
});

const PATH = '/clipboard.device.v1.PublicDeviceService/UpdatePresence';

describe('CORS', () => {
  test('a preflight from an allowed origin allows the device secret', async () => {
    api = await startTestApi();
    const res = await fetch(`${api.url}${PATH}`, {
      method: 'OPTIONS',
      headers: {
        origin: 'http://localhost:5173',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type,x-device-secret',
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(
      'http://localhost:5173',
    );
    const allowed = res.headers
      .get('access-control-allow-headers')
      ?.toLowerCase()
      .split(/,\s*/);
    expect(allowed).toEqual(
      expect.arrayContaining([
        'x-device-secret',
        'authorization',
        'content-type',
      ]),
    );
    expect(res.headers.get('access-control-allow-methods')).toContain('POST');
    expect(res.headers.get('access-control-max-age')).toBe('7200');
  });

  test('a browser may cache a preflight for CORS_PREFLIGHT_MAX_AGE', async () => {
    api = await startTestApi({ env: { CORS_PREFLIGHT_MAX_AGE: '10m' } });
    const res = await fetch(`${api.url}${PATH}`, {
      method: 'OPTIONS',
      headers: {
        origin: 'http://localhost:5173',
        'access-control-request-method': 'POST',
      },
    });
    expect(res.headers.get('access-control-max-age')).toBe('600');
  });

  test('another origin gets no CORS headers', async () => {
    api = await startTestApi();
    const res = await fetch(`${api.url}${PATH}`, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://evil.example',
        'access-control-request-method': 'POST',
      },
    });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  test('responses to an allowed origin expose Connect headers', async () => {
    api = await startTestApi({
      env: { CORS_ORIGINS: 'https://app.example,http://localhost:5173' },
    });
    const res = await fetch(`${api.url}${PATH}`, {
      method: 'POST',
      headers: {
        origin: 'https://app.example',
        'content-type': 'application/json',
      },
      body: '{}',
    });
    expect(res.headers.get('access-control-allow-origin')).toBe(
      'https://app.example',
    );
    expect(res.headers.get('vary')).toContain('Origin');
    expect(res.headers.get('access-control-expose-headers')).toBeTruthy();
  });
});

const PROXY_SECRET = 'p'.repeat(48);

/** A RateLimiter that counts its calls, over the memory one. */
function countingLimiter() {
  const inner = flexibleRateLimiter(
    loadServerConfig({}).config.rateLimits,
    'memory',
  );
  let calls = 0;
  const limiter: RateLimiter = {
    consume(limit, subject, amount) {
      calls++;
      return inner.consume(limit, subject, amount);
    },
  };
  return { limiter, calls: () => calls };
}

describe('the trusted proxy secret', () => {
  test('a request without it is refused with a plain 403, before CORS and the pipeline', async () => {
    const { limiter, calls } = countingLimiter();
    api = await startTestApi({
      env: { TRUSTED_PROXY_SECRET: PROXY_SECRET },
      rateLimiter: limiter,
    });
    const preflight = await fetch(`${api.url}${PATH}`, {
      method: 'OPTIONS',
      headers: {
        origin: 'http://localhost:5173',
        'access-control-request-method': 'POST',
      },
    });
    expect(preflight.status).toBe(403);
    expect(preflight.headers.get('access-control-allow-origin')).toBeNull();
    expect(await preflight.text()).toBe('');

    const device = await newDevice();
    for (const secret of [undefined, 'p'.repeat(47), `${PROXY_SECRET}p`]) {
      const res = await fetch(`${api.url}${PATH}`, {
        method: 'POST',
        headers: {
          ...callHeaders(device),
          ...(secret === undefined ? {} : { 'x-proxy-secret': secret }),
          origin: 'http://localhost:5173',
          'content-type': 'application/json',
        },
        body: '{}',
      });
      expect(res.status, String(secret?.length)).toBe(403);
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
      expect(await res.text()).toBe('');
    }
    expect(calls()).toBe(0);
    expect(api.callers).toEqual([]);
  });

  test("a refused request's body isn't read: the connection closes after the 403", async () => {
    api = await startTestApi({ env: { TRUSTED_PROXY_SECRET: PROXY_SECRET } });
    const { hostname, port } = new URL(api.url);
    const socket = connect(Number(port), hostname);
    const answer = new Promise<string>((resolve, reject) => {
      let text = '';
      socket.setEncoding('latin1');
      socket.on('data', (chunk: string) => (text += chunk));
      // The server ends the connection itself: the body never ends here.
      socket.on('end', () => resolve(text));
      socket.on('error', reject);
    });
    socket.write(
      `POST ${PATH} HTTP/1.1\r\nHost: ${hostname}\r\n` +
        'Content-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n' +
        '1\r\n{\r\n',
    );
    const text = await answer;
    socket.destroy();
    expect(text).toMatch(/^HTTP\/1\.1 403 /);
    expect(text.toLowerCase()).toContain('connection: close');
  });

  test('a request with it goes on to CORS and the pipeline', async () => {
    api = await startTestApi({ env: { TRUSTED_PROXY_SECRET: PROXY_SECRET } });
    const preflight = await fetch(`${api.url}${PATH}`, {
      method: 'OPTIONS',
      headers: {
        'x-proxy-secret': PROXY_SECRET,
        origin: 'http://localhost:5173',
        'access-control-request-method': 'POST',
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(
      'http://localhost:5173',
    );

    const device = await newDevice();
    await api
      .client(PublicDeviceService, {
        ...callHeaders(device),
        'x-proxy-secret': PROXY_SECRET,
      })
      .updatePresence({});
    expect(api.callers).toHaveLength(1);
  });

  test('it comes in TRUSTED_PROXY_SECRET_HEADER', async () => {
    api = await startTestApi({
      env: {
        TRUSTED_PROXY_SECRET: PROXY_SECRET,
        TRUSTED_PROXY_SECRET_HEADER: 'X-Edge-Secret',
      },
    });
    const status = async (header: string) =>
      (
        await fetch(`${api!.url}${PATH}`, {
          method: 'OPTIONS',
          headers: {
            [header]: PROXY_SECRET,
            origin: 'http://localhost:5173',
            'access-control-request-method': 'POST',
          },
        })
      ).status;
    expect(await status('x-proxy-secret')).toBe(403);
    expect(await status('x-edge-secret')).toBe(204);
  });

  test('the blob routes of STORAGE_DRIVER=disk need it too', async () => {
    const served: string[] = [];
    api = await startTestApi({
      env: { TRUSTED_PROXY_SECRET: PROXY_SECRET },
      blobRoutes: (req, res) => {
        served.push(req.url ?? '');
        res.writeHead(200, { 'content-length': '0' }).end();
      },
    });
    const without = await fetch(`${api.url}/blobs/x`);
    expect(without.status).toBe(403);
    expect(served).toEqual([]);
    const withIt = await fetch(`${api.url}/blobs/x`, {
      headers: { 'x-proxy-secret': PROXY_SECRET },
    });
    expect(withIt.status).toBe(200);
    expect(served).toEqual(['/blobs/x']);
  });

  test('without TRUSTED_PROXY_SECRET, nothing is checked', async () => {
    api = await startTestApi();
    const device = await newDevice();
    await api
      .client(PublicDeviceService, callHeaders(device))
      .updatePresence({});
    expect(api.callers).toHaveLength(1);
  });
});

describe('GET /health', () => {
  test('answers 200 with no device secret', async () => {
    api = await startTestApi();
    const res = await fetch(`${api.url}/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.text()).toBe('ok');
  });

  test('needs no proxy secret, for the probes of a platform and a load balancer', async () => {
    api = await startTestApi({ env: { TRUSTED_PROXY_SECRET: PROXY_SECRET } });
    expect((await fetch(`${api.url}/health`)).status).toBe(200);
    expect((await fetch(`${api.url}/health?probe=1`)).status).toBe(200);
    expect((await fetch(`${api.url}/health`, { method: 'HEAD' })).status).toBe(
      200,
    );
  });

  test('another method or path still needs the proxy secret', async () => {
    api = await startTestApi({ env: { TRUSTED_PROXY_SECRET: PROXY_SECRET } });
    expect((await fetch(`${api.url}/health`, { method: 'POST' })).status).toBe(
      403,
    );
    expect((await fetch(`${api.url}/healthz`)).status).toBe(403);
    expect((await fetch(`${api.url}/health/x`)).status).toBe(403);
  });
});

describe('registerServices', () => {
  test('a service in the wrong list fails at startup', () => {
    expect(() =>
      createRouterTransport((router) =>
        registerServices(
          router,
          { public: [{ service: AuthDeviceService, impl: {} }], auth: [] },
          true,
        ),
      ),
    ).toThrow(/AuthDeviceService/);
    expect(() =>
      createRouterTransport((router) =>
        registerServices(
          router,
          { public: [], auth: [{ service: PublicDeviceService, impl: {} }] },
          true,
        ),
      ),
    ).toThrow(/PublicDeviceService/);
  });
});
