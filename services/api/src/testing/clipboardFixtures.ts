import { create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import {
  Clipboard_KeyAlgorithm,
  Clipboard_State,
  type ClipboardRecord,
  ClipboardRecordSchema,
  DeviceInfoSchema,
  Member_Status,
  Member_Via,
  type MemberRecord,
  MemberRecordSchema,
  Tier,
} from '@clipboard/proto-gen';

/*
 * Records for store tests: an open clipboard and a member entry, with times
 * relative to `now`.
 */

export function clipboardRecord(options: {
  id: string;
  now: number;
  idleMs?: number;
  maxMs?: number;
  code?: string;
  ownerStreamId?: string;
}): ClipboardRecord {
  const { now } = options;
  return create(ClipboardRecordSchema, {
    id: options.id,
    code: options.code ?? '7Q4KX9',
    owner: {
      deviceId: 'owner-device',
      info: create(DeviceInfoSchema, { name: 'Mango' }),
    },
    ownerPublicKey: new Uint8Array(32).fill(7),
    ownerKeyAlgorithm: Clipboard_KeyAlgorithm.X25519,
    state: Clipboard_State.OPEN,
    idleExpiresAt: timestampFromMs(now + (options.idleMs ?? 600_000)),
    maxExpiresAt: timestampFromMs(now + (options.maxMs ?? 86_400_000)),
    createdAt: timestampFromMs(now),
    ownerStreamId: options.ownerStreamId ?? 'owner-stream',
    ownerTier: Tier.ANONYMOUS,
    updatedAt: timestampFromMs(now),
  });
}

export function memberRecord(options: {
  id: string;
  clipboardId: string;
  now: number;
  deviceId?: string;
  status?: Member_Status;
}): MemberRecord {
  return create(MemberRecordSchema, {
    id: options.id,
    deviceId: options.deviceId ?? `device-${options.id}`,
    info: create(DeviceInfoSchema, { name: 'Kiwi' }),
    via: Member_Via.CODE,
    status: options.status ?? Member_Status.PENDING,
    publicIp: '203.0.113.7',
    createdAt: timestampFromMs(options.now),
    clipboardId: options.clipboardId,
    streamId: `stream-${options.id}`,
    updatedAt: timestampFromMs(options.now),
    keyCommitment: new Uint8Array(32).fill(1),
  });
}
