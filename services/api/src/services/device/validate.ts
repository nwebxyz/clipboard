import { create, type DescEnum } from '@bufbuild/protobuf';
import {
  DEVICE_NAME_MAX_LENGTH,
  DEVICE_NAME_MIN_LENGTH,
} from '@clipboard/config';
import {
  Device_KeyAlgorithm,
  type DeviceInfo,
  DeviceInfo_ClientSchema,
  DeviceInfo_OsSchema,
  DeviceInfo_TypeSchema,
  DeviceInfoSchema,
} from '@clipboard/proto-gen';
import { invalidArgument } from '../../errors';

/*
 * What the device RPCs refuse with invalid_argument (docs/devices.md,
 * "Renaming" and "Logging in and out"). Names are counted in characters (code
 * points) after trimming, and stored trimmed.
 */

/** Ed25519 public keys are 32 bytes: the algorithm fixes it, not a contract. */
const ED25519_PUBLIC_KEY_BYTES = 32;

const NAME_MESSAGE = `Device names are ${DEVICE_NAME_MIN_LENGTH} to ${DEVICE_NAME_MAX_LENGTH} characters.`;

export function checkedName(name: string | undefined): string {
  const trimmed = (name ?? '').trim();
  const length = [...trimmed].length;
  if (length < DEVICE_NAME_MIN_LENGTH || length > DEVICE_NAME_MAX_LENGTH) {
    throw invalidArgument(NAME_MESSAGE);
  }
  return trimmed;
}

/**
 * The info with its name checked and trimmed. Type, OS and client are only
 * shown, so a value this API doesn't know reads as unknown instead of
 * failing the call.
 */
export function checkedInfo(info: DeviceInfo | undefined): DeviceInfo {
  return create(DeviceInfoSchema, {
    name: checkedName(info?.name),
    type: known(DeviceInfo_TypeSchema, info?.type ?? 0),
    os: known(DeviceInfo_OsSchema, info?.os ?? 0),
    client: known(DeviceInfo_ClientSchema, info?.client ?? 0),
  });
}

export function checkSigningKey(
  algorithm: Device_KeyAlgorithm,
  key: Uint8Array,
): void {
  if (
    algorithm !== Device_KeyAlgorithm.ED25519 ||
    key.length !== ED25519_PUBLIC_KEY_BYTES
  ) {
    throw invalidArgument(
      'The signing key must be a 32-byte Ed25519 public key.',
    );
  }
}

/** A target device's ID, which a request must name. */
export function checkedTargetId(id: string): string {
  if (id === '') {
    throw invalidArgument('A device ID is required.');
  }
  return id;
}

function known(schema: DescEnum, value: number): number {
  return schema.values.some((v) => v.number === value) ? value : 0;
}
