import { clone, create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import {
  DEVICE_NAME_MAX_LENGTH,
  DEVICE_NAME_MIN_LENGTH,
} from '@clipboard/config';
import { type DeviceInfo, DeviceInfoSchema } from '@clipboard/proto-gen';

/*
 * Device names, as the API checks them (docs/devices.md, "Renaming"): 1 to
 * 64 characters (code points) after trimming, or invalid_argument on
 * Subscribe, UpdatePresence, CreateDevice and UpdateDevice. Kept trimmed.
 */

/** `name` trimmed, or invalid_argument when it's too short or too long. */
export function checkedName(name: string | undefined): string {
  const trimmed = (name ?? '').trim();
  const length = [...trimmed].length;
  if (length < DEVICE_NAME_MIN_LENGTH || length > DEVICE_NAME_MAX_LENGTH) {
    throw new ConnectError('Malformed name.', Code.InvalidArgument);
  }
  return trimmed;
}

/** `info` with another name: a copy. */
export function withName(
  info: DeviceInfo | undefined,
  name: string,
): DeviceInfo {
  const next = info ? clone(DeviceInfoSchema, info) : create(DeviceInfoSchema);
  next.name = name;
  return next;
}

/** `info` with its name checked and trimmed: a copy. */
export function checkedInfo(info: DeviceInfo | undefined): DeviceInfo {
  return withName(info, checkedName(info?.name));
}
