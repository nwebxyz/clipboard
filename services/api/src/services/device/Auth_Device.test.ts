import { create } from '@bufbuild/protobuf';
import { generateSigningKeyPair } from '@clipboard/crypto';
import {
  AuthDeviceService,
  Device_KeyAlgorithm,
  DeviceError_Reason,
  DeviceErrorSchema,
  DeviceInfo_Client,
  DeviceInfo_Os,
  DeviceInfo_Type,
  DeviceInfoSchema,
  Tier,
} from '@clipboard/proto-gen';
import { Code, ConnectError } from '@connectrpc/connect';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { topics } from '../../stores/events';
import { callHeaders, newDevice, type TestDevice } from '../../testing/callers';
import { presenceRecord } from '../../testing/presenceStoreContract';
import {
  startServicesApi,
  type TestApi,
  type TestStores,
} from '../../testing/harness';

let api: (TestApi & { stores: TestStores }) | undefined;
afterEach(async () => {
  await api?.close();
  api = undefined;
});

async function start(env?: Record<string, string>) {
  api = await startServicesApi(env === undefined ? {} : { env });
  return api;
}

const info = (name = 'Mango') =>
  create(DeviceInfoSchema, {
    name,
    type: DeviceInfo_Type.DESKTOP,
    os: DeviceInfo_Os.MACOS,
    client: DeviceInfo_Client.CHROME,
  });

async function signingKey(): Promise<Uint8Array> {
  return (await generateSigningKeyPair()).publicKey;
}

function client(device: TestDevice, user: string) {
  return api!.client(AuthDeviceService, callHeaders(device, { user }));
}

async function register(
  user: string,
  options: { device?: TestDevice; name?: string } = {},
) {
  const device = options.device ?? (await newDevice());
  const created = await client(device, user).createDevice({
    info: info(options.name),
    signingPublicKey: await signingKey(),
    signingAlgorithm: Device_KeyAlgorithm.ED25519,
  });
  return { device, created };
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

describe('CreateDevice', () => {
  test('registers and returns the device', async () => {
    await start();
    const device = await newDevice();
    const key = await signingKey();
    const created = await client(device, 'u1').createDevice({
      info: info(' Mango '),
      signingPublicKey: key,
      signingAlgorithm: Device_KeyAlgorithm.ED25519,
    });
    expect(created).toMatchObject({
      id: device.id,
      info: { name: 'Mango', type: DeviceInfo_Type.DESKTOP },
      signingPublicKey: key,
      signingAlgorithm: Device_KeyAlgorithm.ED25519,
      online: false,
    });
    expect(created.createdAt).toBeDefined();
    expect((await api!.stores.database.devices.get(device.id))?.userId).toBe(
      'u1',
    );
  });

  test('publishes the account topic for a new device only', async () => {
    await start();
    const publish = vi.spyOn(api!.stores.events, 'publish');
    const device = await newDevice();
    const key = await signingKey();
    const request = {
      info: info(),
      signingPublicKey: key,
      signingAlgorithm: Device_KeyAlgorithm.ED25519,
    };
    await client(device, 'u1').createDevice(request);
    expect(publish.mock.calls).toEqual([[topics.user('u1')]]);
    await client(device, 'u1').createDevice(request);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  test('again is idempotent, refreshes type/os/client, keeps the name', async () => {
    await start();
    const device = await newDevice();
    const key = await signingKey();
    await client(device, 'u1').createDevice({
      info: info('Mango'),
      signingPublicKey: key,
      signingAlgorithm: Device_KeyAlgorithm.ED25519,
    });
    const again = await client(device, 'u1').createDevice({
      info: create(DeviceInfoSchema, {
        name: 'Kiwi',
        type: DeviceInfo_Type.MOBILE,
        os: DeviceInfo_Os.IOS,
        client: DeviceInfo_Client.SAFARI,
      }),
      signingPublicKey: key,
      signingAlgorithm: Device_KeyAlgorithm.ED25519,
    });
    expect(again.info).toMatchObject({
      name: 'Mango',
      type: DeviceInfo_Type.MOBILE,
      os: DeviceInfo_Os.IOS,
      client: DeviceInfo_Client.SAFARI,
    });
    expect(await api!.stores.database.devices.countByUser('u1')).toBe(1);
  });

  test('another key is SIGNING_KEY_CHANGED', async () => {
    await start();
    const { device } = await register('u1');
    expect(
      await refusal(
        client(device, 'u1').createDevice({
          info: info(),
          signingPublicKey: await signingKey(),
          signingAlgorithm: Device_KeyAlgorithm.ED25519,
        }),
      ),
    ).toEqual({
      code: Code.FailedPrecondition,
      reason: DeviceError_Reason.SIGNING_KEY_CHANGED,
    });
  });

  test('the 11th device of a free account is DEVICE_LIMIT', async () => {
    await start();
    for (let i = 0; i < 10; i++) {
      await register('u1');
    }
    expect(await refusal(register('u1'))).toEqual({
      code: Code.ResourceExhausted,
      reason: DeviceError_Reason.DEVICE_LIMIT,
    });
    expect(await api!.stores.database.devices.countByUser('u1')).toBe(10);
  });

  test('a device already registered still passes at the limit', async () => {
    await start({ LIMIT_FREE_MAX_DEVICES: '1' });
    const device = await newDevice();
    const key = await signingKey();
    const request = {
      info: info(),
      signingPublicKey: key,
      signingAlgorithm: Device_KeyAlgorithm.ED25519,
    };
    await client(device, 'u1').createDevice(request);
    await expect(
      client(device, 'u1').createDevice(request),
    ).resolves.toMatchObject({ id: device.id });
  });

  test('LIMIT_FREE_MAX_DEVICES=unlimited lets it in', async () => {
    await start({ LIMIT_FREE_MAX_DEVICES: 'unlimited' });
    for (let i = 0; i < 11; i++) {
      await register('u1');
    }
    expect(await api!.stores.database.devices.countByUser('u1')).toBe(11);
  });

  test('a paid user uses LIMIT_PAID_MAX_DEVICES', async () => {
    await start({ LIMIT_FREE_MAX_DEVICES: '1', LIMIT_PAID_MAX_DEVICES: '2' });
    await api!.stores.database.users.getOrCreate('p1', Tier.PAID);
    await register('p1');
    await register('p1');
    expect(await refusal(register('p1'))).toEqual({
      code: Code.ResourceExhausted,
      reason: DeviceError_Reason.DEVICE_LIMIT,
    });
  });

  test('bad name or key is invalid_argument', async () => {
    await start();
    const device = await newDevice();
    const key = await signingKey();
    const calls = [
      { info: info(''), signingPublicKey: key },
      { info: info('a'.repeat(65)), signingPublicKey: key },
      { signingPublicKey: key },
      { info: info(), signingPublicKey: key.slice(0, 31) },
      {
        info: info(),
        signingPublicKey: key,
        signingAlgorithm: Device_KeyAlgorithm.UNKNOWN,
      },
    ];
    for (const request of calls) {
      expect(
        await refusal(
          client(device, 'u1').createDevice({
            signingAlgorithm: Device_KeyAlgorithm.ED25519,
            ...request,
          }),
        ),
      ).toEqual({ code: Code.InvalidArgument, reason: undefined });
    }
    expect(await api!.stores.database.devices.get(device.id)).toBeUndefined();
  });
});

describe('GetDevices', () => {
  test('is oldest first with online from presence', async () => {
    await start();
    const first = await register('u1', { name: 'First' });
    const second = await register('u1', { name: 'Second' });
    await register('u2');
    await api!.stores.presence.open(
      presenceRecord({
        streamId: 's1',
        deviceId: second.device.id,
        ipGroup: '203.0.113.7',
        createdAt: Date.now(),
      }),
      10,
    );
    const { devices } = await client(first.device, 'u1').getDevices({});
    expect(devices.map((d) => [d.info?.name, d.online])).toEqual([
      ['First', false],
      ['Second', true],
    ]);
  });
});

describe('UpdateDevice', () => {
  test('renames, updates open presence records, publishes', async () => {
    await start();
    const caller = await register('u1');
    const target = await register('u1', { name: 'Old' });
    const now = Date.now();
    for (const [streamId, ipGroup] of [
      ['s1', '203.0.113.7'],
      ['s2', '203.0.113.7'],
      ['s3', '198.51.100.1'],
    ] as const) {
      await api!.stores.presence.open(
        presenceRecord({
          streamId,
          deviceId: target.device.id,
          ipGroup,
          createdAt: now,
          userId: 'u1',
          name: 'Old',
        }),
        10,
      );
    }
    const publish = vi.spyOn(api!.stores.events, 'publish');
    const renamed = await client(caller.device, 'u1').updateDevice({
      id: target.device.id,
      name: ' New ',
    });
    expect(renamed.info?.name).toBe('New');
    expect(renamed.online).toBe(true);
    for (const s of ['s1', 's2', 's3']) {
      expect((await api!.stores.presence.get(s))?.info?.name).toBe('New');
    }
    expect(publish.mock.calls.map(([t]) => t).sort()).toEqual(
      [
        topics.user('u1'),
        topics.ip('203.0.113.7'),
        topics.ip('198.51.100.1'),
      ].sort(),
    );
  });

  test('without a name returns it unchanged', async () => {
    await start();
    const { device, created } = await register('u1');
    const publish = vi.spyOn(api!.stores.events, 'publish');
    const same = await client(device, 'u1').updateDevice({ id: device.id });
    expect(same).toEqual(created);
    expect(publish).not.toHaveBeenCalled();
  });

  test('a bad name is invalid_argument', async () => {
    await start();
    const { device } = await register('u1');
    expect(
      await refusal(
        client(device, 'u1').updateDevice({ id: device.id, name: '  ' }),
      ),
    ).toEqual({ code: Code.InvalidArgument, reason: undefined });
  });

  test("another account's device is not_found", async () => {
    await start();
    const mine = await register('u1');
    const theirs = await register('u2');
    for (const request of [
      { id: theirs.device.id, name: 'Mine now' },
      { id: theirs.device.id },
      { id: 'nobody' },
    ]) {
      expect(
        (await refusal(client(mine.device, 'u1').updateDevice(request))).code,
      ).toBe(Code.NotFound);
    }
    expect(
      (await api!.stores.database.devices.get(theirs.device.id))?.info?.name,
    ).toBe('Mango');
  });

  test('an empty id is invalid_argument', async () => {
    await start();
    const { device } = await register('u1');
    expect(
      (
        await refusal(
          client(device, 'u1').updateDevice({ id: '', name: 'Kiwi' }),
        )
      ).code,
    ).toBe(Code.InvalidArgument);
  });
});

describe('DeleteDevice', () => {
  test("removes; another account's is not_found", async () => {
    await start();
    const mine = await register('u1');
    const lost = await register('u1');
    const theirs = await register('u2');
    const publish = vi.spyOn(api!.stores.events, 'publish');
    await client(mine.device, 'u1').deleteDevice({ id: lost.device.id });
    expect(
      await api!.stores.database.devices.get(lost.device.id),
    ).toBeUndefined();
    expect(publish.mock.calls).toEqual([[topics.user('u1')]]);
    expect(
      (
        await refusal(
          client(mine.device, 'u1').deleteDevice({ id: theirs.device.id }),
        )
      ).code,
    ).toBe(Code.NotFound);
    expect(
      (await refusal(client(mine.device, 'u1').deleteDevice({ id: '' }))).code,
    ).toBe(Code.InvalidArgument);
    expect(
      await api!.stores.database.devices.get(theirs.device.id),
    ).toBeDefined();
  });
});
