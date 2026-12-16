import { create } from '@bufbuild/protobuf';
import {
  type Device,
  type DeviceRecord,
  DeviceSchema,
} from '@clipboard/proto-gen';

/**
 * A stored device as the API returns it. Device and DeviceRecord are
 * separate messages, so a stored field such as user_id never reaches a
 * response.
 */
export function toDevice(record: DeviceRecord, online: boolean): Device {
  return create(DeviceSchema, {
    id: record.id,
    ...(record.info === undefined ? {} : { info: record.info }),
    signingPublicKey: record.signingPublicKey,
    signingAlgorithm: record.signingAlgorithm,
    online,
    ...(record.lastSeenAt === undefined
      ? {}
      : { lastSeenAt: record.lastSeenAt }),
    ...(record.createdAt === undefined ? {} : { createdAt: record.createdAt }),
  });
}
