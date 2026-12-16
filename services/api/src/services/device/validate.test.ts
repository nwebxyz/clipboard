import { create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import {
  Device_KeyAlgorithm,
  DeviceInfo_Client,
  DeviceInfo_Os,
  DeviceInfo_Type,
  DeviceInfoSchema,
  DeviceRecordSchema,
} from '@clipboard/proto-gen';
import { Code, ConnectError } from '@connectrpc/connect';
import { describe, expect, test } from 'vitest';
import { invalidArgument } from '../../errors';
import {
  checkedInfo,
  checkedName,
  checkedTargetId,
  checkSigningKey,
} from './validate';
import { toDevice } from './view';

function codeOf(run: () => unknown): Code | undefined {
  try {
    run();
  } catch (err) {
    return err instanceof ConnectError ? err.code : undefined;
  }
  return undefined;
}

test('invalidArgument is a bare invalid_argument with the message', () => {
  const err = invalidArgument('Nope.');
  expect(err.code).toBe(Code.InvalidArgument);
  expect(err.rawMessage).toBe('Nope.');
  expect(err.details).toEqual([]);
});

describe('checkedName', () => {
  test('trims', () => {
    expect(checkedName('  Mango  ')).toBe('Mango');
  });

  test('refuses an empty, blank or missing name', () => {
    for (const name of ['', '   ', undefined]) {
      expect(codeOf(() => checkedName(name))).toBe(Code.InvalidArgument);
    }
  });

  test('counts characters, not UTF-16 units: 64 emoji pass, 65 letters fail', () => {
    expect(checkedName('🍋'.repeat(64))).toBe('🍋'.repeat(64));
    expect(codeOf(() => checkedName('a'.repeat(65)))).toBe(
      Code.InvalidArgument,
    );
  });

  test('says what the rule is', () => {
    expect(() => checkedName('')).toThrow(
      'Device names are 1 to 64 characters.',
    );
  });
});

describe('checkedInfo', () => {
  test('keeps known values and trims the name', () => {
    const info = create(DeviceInfoSchema, {
      name: ' Kiwi ',
      type: DeviceInfo_Type.MOBILE,
      os: DeviceInfo_Os.IOS,
      client: DeviceInfo_Client.SAFARI,
    });
    expect(checkedInfo(info)).toEqual({ ...info, name: 'Kiwi' });
  });

  test('sets values outside the known ones to unknown', () => {
    const info = create(DeviceInfoSchema, {
      name: 'Kiwi',
      type: 99 as DeviceInfo_Type,
      os: 99 as DeviceInfo_Os,
      client: 99 as DeviceInfo_Client,
    });
    const checked = checkedInfo(info);
    expect(checked.type).toBe(DeviceInfo_Type.UNKNOWN);
    expect(checked.os).toBe(DeviceInfo_Os.UNKNOWN);
    expect(checked.client).toBe(DeviceInfo_Client.UNKNOWN);
  });

  test('refuses a missing info', () => {
    expect(codeOf(() => checkedInfo(undefined))).toBe(Code.InvalidArgument);
  });
});

describe('checkSigningKey', () => {
  test('takes a 32-byte Ed25519 key', () => {
    expect(() =>
      checkSigningKey(Device_KeyAlgorithm.ED25519, new Uint8Array(32)),
    ).not.toThrow();
  });

  test('refuses another length or algorithm', () => {
    expect(
      codeOf(() =>
        checkSigningKey(Device_KeyAlgorithm.ED25519, new Uint8Array(31)),
      ),
    ).toBe(Code.InvalidArgument);
    expect(
      codeOf(() =>
        checkSigningKey(Device_KeyAlgorithm.UNKNOWN, new Uint8Array(32)),
      ),
    ).toBe(Code.InvalidArgument);
    expect(() =>
      checkSigningKey(Device_KeyAlgorithm.UNKNOWN, new Uint8Array(32)),
    ).toThrow('The signing key must be a 32-byte Ed25519 public key.');
  });
});

describe('checkedTargetId', () => {
  test('passes an id through and refuses an empty one', () => {
    expect(checkedTargetId('abc')).toBe('abc');
    expect(() => checkedTargetId('')).toThrow('A device ID is required.');
  });
});

test('toDevice copies what a client sees, never the user', () => {
  const record = create(DeviceRecordSchema, {
    id: 'd1',
    userId: 'u1',
    info: create(DeviceInfoSchema, { name: 'Mango' }),
    signingPublicKey: new Uint8Array(32).fill(1),
    signingAlgorithm: Device_KeyAlgorithm.ED25519,
    lastSeenAt: timestampFromMs(1000),
    createdAt: timestampFromMs(500),
    updatedAt: timestampFromMs(800),
  });
  const device = toDevice(record, true);
  expect(device).toMatchObject({
    id: 'd1',
    info: record.info,
    signingPublicKey: record.signingPublicKey,
    signingAlgorithm: Device_KeyAlgorithm.ED25519,
    online: true,
    lastSeenAt: record.lastSeenAt,
    createdAt: record.createdAt,
  });
  expect(device).not.toHaveProperty('userId');
  expect(device).not.toHaveProperty('updatedAt');
});
