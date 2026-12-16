import { create } from '@bufbuild/protobuf';
import {
  AuthDeviceService,
  DeviceInfoSchema,
  PublicDeviceService,
} from '@clipboard/proto-gen';
import { Code, ConnectError } from '@connectrpc/connect';
import { afterEach, expect, test, vi } from 'vitest';
import { callHeaders, newDevice } from '../testing/callers';
import {
  memoryStores,
  startServicesApi,
  type TestApi,
} from '../testing/harness';

/*
 * A store that fails mid-call (Redis or the database gone) is `unavailable`
 * to the client, and its message, which can name internal hosts, never
 * leaves the API.
 */

let api: TestApi | undefined;
afterEach(async () => {
  await api?.close();
  api = undefined;
  vi.restoreAllMocks();
});

const SECRET_HOST = 'redis.internal.example:6379';

async function failure(call: Promise<unknown>) {
  return call.then(
    () => undefined,
    (e: unknown) => ConnectError.from(e),
  );
}

test('a failing store in a unary handler is unavailable, without its message', async () => {
  const stores = memoryStores();
  vi.spyOn(stores.presence, 'listDevice').mockRejectedValue(
    new Error(`connect ECONNREFUSED ${SECRET_HOST}`),
  );
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  api = await startServicesApi({ stores });
  const err = await failure(
    api
      .client(PublicDeviceService, callHeaders(await newDevice()))
      .updatePresence({ info: create(DeviceInfoSchema, { name: 'Kiwi' }) }),
  );
  expect(err?.code).toBe(Code.Unavailable);
  expect(err?.rawMessage).not.toContain(SECRET_HOST);
  expect(stderr).toHaveBeenCalled();
});

test('errors the handler meant still pass through', async () => {
  api = await startServicesApi();
  const err = await failure(
    api
      .client(AuthDeviceService, callHeaders(await newDevice(), { user: 'u1' }))
      .deleteDevice({ id: 'nobody' }),
  );
  expect(err?.code).toBe(Code.NotFound);
});
