import { createRouterTransport } from '@connectrpc/connect';
import { AuthDeviceService, PublicDeviceService } from '@clipboard/proto-gen';
import { afterEach, describe, expect, test } from 'vitest';
import { startTestApi, type TestApi } from '../testing/harness';
import { registerServices } from './routes';

/*
 * CORS (exact origins from CORS_ORIGINS, the device secret header allowed)
 * and service registration by name.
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
