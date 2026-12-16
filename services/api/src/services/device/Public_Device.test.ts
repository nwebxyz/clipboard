import { create } from '@bufbuild/protobuf';
import { generateSigningKeyPair } from '@clipboard/crypto';
import {
  AuthDeviceService,
  Device_KeyAlgorithm,
  DeviceInfo_Client,
  DeviceInfo_Os,
  DeviceInfo_Type,
  DeviceInfoSchema,
  PublicDeviceService,
} from '@clipboard/proto-gen';
import { Code, ConnectError } from '@connectrpc/connect';
import { afterEach, expect, test, vi } from 'vitest';
import { topics } from '../../stores/events';
import { callHeaders, newDevice, type TestDevice } from '../../testing/callers';
import {
  startServicesApi,
  type TestApi,
  type TestStores,
} from '../../testing/harness';
import { presenceRecord } from '../../testing/presenceStoreContract';

let api: (TestApi & { stores: TestStores }) | undefined;
afterEach(async () => {
  await api?.close();
  api = undefined;
});

const renamed = create(DeviceInfoSchema, {
  name: ' Kiwi ',
  type: DeviceInfo_Type.MOBILE,
  os: DeviceInfo_Os.ANDROID,
  client: DeviceInfo_Client.FIREFOX,
});

/** Opens a stream record for `device` on `ipGroup`, signed in as `userId` if given. */
async function openStream(
  streamId: string,
  device: TestDevice,
  ipGroup: string,
  userId?: string,
) {
  await api!.stores.presence.open(
    presenceRecord({
      streamId,
      deviceId: device.id,
      ipGroup,
      createdAt: Date.now(),
      ...(userId === undefined ? {} : { userId }),
    }),
    10,
  );
}

function updatePresence(device: TestDevice, user?: string) {
  return api!
    .client(
      PublicDeviceService,
      callHeaders(device, user === undefined ? {} : { user }),
    )
    .updatePresence({ info: renamed });
}

test("an anonymous rename updates the device's anonymous records on every network and publishes each", async () => {
  api = await startServicesApi();
  const device = await newDevice();
  await openStream('s1', device, '203.0.113.7');
  await openStream('s2', device, '198.51.100.1');
  await openStream('s3', await newDevice(), '203.0.113.7');
  const publish = vi.spyOn(api.stores.events, 'publish');
  await updatePresence(device);
  for (const s of ['s1', 's2']) {
    expect((await api.stores.presence.get(s))?.info).toEqual({
      ...renamed,
      name: 'Kiwi',
    });
  }
  expect((await api.stores.presence.get('s3'))?.info?.name).toBe('Mango');
  expect(publish.mock.calls.map(([t]) => t).sort()).toEqual(
    [topics.ip('203.0.113.7'), topics.ip('198.51.100.1')].sort(),
  );
});

test('a signed-in record of the same device is untouched by an anonymous call', async () => {
  api = await startServicesApi();
  const device = await newDevice();
  await openStream('s1', device, '203.0.113.7', 'u1');
  await openStream('s2', device, '203.0.113.7');
  await updatePresence(device);
  expect((await api.stores.presence.get('s1'))?.info?.name).toBe('Mango');
  expect((await api.stores.presence.get('s2'))?.info?.name).toBe('Kiwi');
});

test('a signed-in unregistered device renames its signed-in records only', async () => {
  api = await startServicesApi();
  const device = await newDevice();
  await openStream('s1', device, '203.0.113.7', 'u1');
  await openStream('s2', device, '203.0.113.7');
  await updatePresence(device, 'u1');
  expect((await api.stores.presence.get('s1'))?.info?.name).toBe('Kiwi');
  expect((await api.stores.presence.get('s2'))?.info?.name).toBe('Mango');
});

test("a registered device's call changes nothing", async () => {
  api = await startServicesApi();
  const device = await newDevice();
  await api
    .client(AuthDeviceService, callHeaders(device, { user: 'u1' }))
    .createDevice({
      info: create(DeviceInfoSchema, { name: 'Mango' }),
      signingPublicKey: (await generateSigningKeyPair()).publicKey,
      signingAlgorithm: Device_KeyAlgorithm.ED25519,
    });
  await openStream('s1', device, '203.0.113.7', 'u1');
  const publish = vi.spyOn(api.stores.events, 'publish');
  await expect(updatePresence(device, 'u1')).resolves.toBeDefined();
  expect((await api.stores.presence.get('s1'))?.info?.name).toBe('Mango');
  expect(publish).not.toHaveBeenCalled();
});

test('a bad name is invalid_argument', async () => {
  api = await startServicesApi();
  const device = await newDevice();
  const client = api.client(PublicDeviceService, callHeaders(device));
  for (const info of [
    create(DeviceInfoSchema, { name: '' }),
    create(DeviceInfoSchema, { name: 'a'.repeat(65) }),
    undefined,
  ]) {
    const err = await client.updatePresence(info ? { info } : {}).then(
      () => undefined,
      (e: unknown) => ConnectError.from(e),
    );
    expect(err?.code).toBe(Code.InvalidArgument);
  }
});

test('no open stream is still a success', async () => {
  api = await startServicesApi();
  await expect(updatePresence(await newDevice())).resolves.toBeDefined();
});

test('works with login off (no database)', async () => {
  api = await startServicesApi({ verifier: null });
  const device = await newDevice();
  await openStream('s1', device, '203.0.113.7');
  await updatePresence(device);
  expect((await api.stores.presence.get('s1'))?.info?.name).toBe('Kiwi');
});
