import { type DeviceRecord, DeviceError_Reason } from '@clipboard/proto-gen';
import {
  Code,
  createContextKey,
  type HandlerContext,
} from '@connectrpc/connect';
import { deviceError } from '../../errors';
import type { CallerCheck } from '../../pipeline';
import type { DeviceStore } from '../../stores/devices';

/*
 * The per-call device check (docs/devices.md, "Every call"): on every
 * signed-in call, public or authenticated, a device ID registered to another
 * account is refused. The caller's own record is kept for the handlers, so a
 * call reads it once.
 */

/** The caller's own DeviceRecord, as the check found it. */
export const deviceRecordKey = createContextKey<DeviceRecord | undefined>(
  undefined,
);

export function deviceCheck(devices: DeviceStore): CallerCheck {
  return async (caller, ctx) => {
    const record = await devices.get(caller.device.id);
    if (record !== undefined && record.userId !== caller.user?.id) {
      throw deviceError(
        Code.PermissionDenied,
        DeviceError_Reason.REGISTERED_TO_ANOTHER_USER,
        'This device is registered to another account.',
      );
    }
    ctx.values.set(deviceRecordKey, record);
  };
}

/** The caller's DeviceRecord when it's registered to the caller (signed in only). */
export function registeredDevice(
  ctx: HandlerContext,
): DeviceRecord | undefined {
  return ctx.values.get(deviceRecordKey);
}
