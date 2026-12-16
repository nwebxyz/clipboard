import {
  AuthDeviceService,
  DeviceError_Reason,
  DeviceErrorSchema,
  PublicDeviceService,
  PublicStreamService,
  Tier,
} from '@clipboard/proto-gen';
import { Code, ConnectError } from '@connectrpc/connect';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { memoryDatabase } from '../../db/memory';
import { callHeaders, newDevice, type TestDevice } from '../../testing/callers';
import { deviceRecord } from '../../testing/deviceStoreContract';
import { startTestApi, type TestApi } from '../../testing/harness';
import { deviceCheck } from './check';

let api: TestApi | undefined;
afterEach(async () => {
  await api?.close();
  api = undefined;
});

/** A test API with the check, and a device registered to u2. */
async function setUp() {
  const db = memoryDatabase();
  const get = vi.spyOn(db.devices, 'get');
  const device = await newDevice();
  await db.users.getOrCreate('u2', Tier.FREE);
  await db.devices.create(deviceRecord('u2', { id: device.id }));
  api = await startTestApi({
    users: db.users,
    checks: [deviceCheck(db.devices)],
  });
  return { api, device, get };
}

async function refusal(call: Promise<unknown>) {
  const err = await call.then(
    () => undefined,
    (e: unknown) => ConnectError.from(e),
  );
  return {
    code: err?.code,
    reason: err?.findDetails(DeviceErrorSchema)[0]?.reason,
  };
}

const calls = (api: TestApi, device: TestDevice, user?: string) => {
  const headers = callHeaders(device, user === undefined ? {} : { user });
  return {
    getDevices: () => api.client(AuthDeviceService, headers).getDevices({}),
    updatePresence: () =>
      api.client(PublicDeviceService, headers).updatePresence({}),
    subscribe: async () => {
      for await (const _ of api
        .client(PublicStreamService, headers)
        .subscribe({})) {
        break;
      }
    },
  };
};

describe('the device check', () => {
  test('a device registered to another account is refused on every signed-in call', async () => {
    const { api, device } = await setUp();
    const call = calls(api, device, 'u1');
    for (const run of [call.getDevices, call.updatePresence, call.subscribe]) {
      expect(await refusal(run())).toEqual({
        code: Code.PermissionDenied,
        reason: DeviceError_Reason.REGISTERED_TO_ANOTHER_USER,
      });
    }
  });

  test("the account's own device passes", async () => {
    const { api, device } = await setUp();
    await expect(calls(api, device, 'u2').getDevices()).resolves.toBeDefined();
  });

  test('a device nobody registered passes', async () => {
    const { api } = await setUp();
    const other = await newDevice();
    await expect(calls(api, other, 'u1').getDevices()).resolves.toBeDefined();
  });

  test('an anonymous call passes without reading the database', async () => {
    const { api, device, get } = await setUp();
    await expect(calls(api, device).updatePresence()).resolves.toBeDefined();
    expect(get).not.toHaveBeenCalled();
  });
});
