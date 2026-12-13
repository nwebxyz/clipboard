import { clone, create } from '@bufbuild/protobuf';
import { Code, ConnectError, type ServiceImpl } from '@connectrpc/connect';
import {
  DEVICE_NAME_MAX_LENGTH,
  DEVICE_NAME_MIN_LENGTH,
  SUGGESTED_HOSTED_MAX_DEVICES,
} from '@clipboard/config';
import { bytesEqual } from '@clipboard/crypto';
import {
  type AuthDeviceService,
  type Device,
  Device_KeyAlgorithm,
  DeviceError_Reason,
  DeviceErrorSchema,
  type DeviceInfo,
  DeviceInfoSchema,
  type DeviceRecord,
  DeviceRecordSchema,
} from '@clipboard/proto-gen';
import type { LoginUser } from '../../client/login.js';
import { type Caller, callerOf } from './callers.js';
import { deviceView, publishAccount, publishPresence } from './presence.js';
import { now, type ServerState } from './state.js';

/*
 * AuthDeviceService (docs/devices.md, "Logging in and out" and "Renaming"):
 * a logged-in device registers itself, and lists, renames and removes the
 * account's devices. A registered device's signing key never changes for its
 * ID. Every change sends "My devices" again to the account's streams.
 */

const KEY_BYTES = 32;

/** Device fields a dishonest server may change on a stored device. */
const PATCHABLE = ['info', 'signingPublicKey', 'signingAlgorithm'] as const;

function deviceError(
  code: Code,
  reason: DeviceError_Reason,
  message: string,
): ConnectError {
  return new ConnectError(message, code, undefined, [
    { desc: DeviceErrorSchema, value: { reason } },
  ]);
}

/** A logged-in caller whose device isn't registered to another account. */
async function accountCaller(
  state: ServerState,
  header: Headers,
): Promise<Caller & { user: LoginUser }> {
  const caller = await callerOf(state, header);
  const { user } = caller;
  if (user === null) {
    throw new ConnectError('Log in first.', Code.Unauthenticated);
  }
  const r = state.devices.get(caller.deviceId);
  if (r !== undefined && r.userId !== user.id) {
    throw deviceError(
      Code.PermissionDenied,
      DeviceError_Reason.REGISTERED_TO_ANOTHER_USER,
      'This device is registered to another account.',
    );
  }
  return { ...caller, user };
}

/** One of the caller's account's devices, or not_found. */
function accountDevice(
  state: ServerState,
  userId: string,
  id: string,
): DeviceRecord {
  const r = state.devices.get(id);
  if (r === undefined || r.userId !== userId) {
    throw new ConnectError('No such device on this account.', Code.NotFound);
  }
  return r;
}

/** `info` with another name: a copy. */
function withName(info: DeviceInfo | undefined, name: string): DeviceInfo {
  const next = info ? clone(DeviceInfoSchema, info) : create(DeviceInfoSchema);
  next.name = name;
  return next;
}

/** A dishonest server: changes a stored device, then lists it as usual. */
export function patchDevice(
  state: ServerState,
  deviceId: string,
  patch: Partial<Device>,
): void {
  const r = state.devices.get(deviceId);
  if (r === undefined) throw new Error('No such registered device.');
  for (const key of PATCHABLE) {
    if (key in patch) Object.assign(r, { [key]: patch[key] });
  }
  publishAccount(state, r.userId);
}

export function authDeviceService(
  state: ServerState,
): Partial<ServiceImpl<typeof AuthDeviceService>> {
  return {
    async createDevice(req, ctx) {
      const caller = await accountCaller(state, ctx.requestHeader);
      if (
        req.signingPublicKey.length !== KEY_BYTES ||
        req.signingAlgorithm !== Device_KeyAlgorithm.ED25519
      ) {
        throw new ConnectError('Malformed signing key.', Code.InvalidArgument);
      }
      const at = now(state);
      const info = req.info ?? create(DeviceInfoSchema);
      let r = state.devices.get(caller.deviceId);
      if (r !== undefined) {
        if (!bytesEqual(r.signingPublicKey, req.signingPublicKey)) {
          throw deviceError(
            Code.FailedPrecondition,
            DeviceError_Reason.SIGNING_KEY_CHANGED,
            'This device is registered with another signing key.',
          );
        }
        // The same device again: its type, OS and client, never its name.
        r.info = withName(info, r.info?.name ?? '');
        r.updatedAt = at;
      } else {
        const tier = caller.tier === 'paid' ? 'paid' : 'free';
        const count = [...state.devices.values()].filter(
          (d) => d.userId === caller.user.id,
        ).length;
        if (count >= SUGGESTED_HOSTED_MAX_DEVICES[tier]) {
          throw deviceError(
            Code.ResourceExhausted,
            DeviceError_Reason.DEVICE_LIMIT,
            'This account has as many devices as it can have.',
          );
        }
        const online = [...state.streams.values()].some(
          (s) => s.deviceId === caller.deviceId,
        );
        r = create(DeviceRecordSchema, {
          id: caller.deviceId,
          userId: caller.user.id,
          info,
          signingPublicKey: new Uint8Array(req.signingPublicKey),
          signingAlgorithm: req.signingAlgorithm,
          lastSeenAt: online ? at : undefined,
          createdAt: at,
          updatedAt: at,
        });
        state.devices.set(r.id, r);
      }
      publishAccount(state, caller.user.id);
      return deviceView(state, r);
    },

    async getDevices(_req, ctx) {
      const caller = await accountCaller(state, ctx.requestHeader);
      const devices = [...state.devices.values()]
        .filter((r) => r.userId === caller.user.id)
        .map((r) => deviceView(state, r));
      return { devices };
    },

    async updateDevice(req, ctx) {
      const caller = await accountCaller(state, ctx.requestHeader);
      const r = accountDevice(state, caller.user.id, req.id);
      if (req.name !== undefined) {
        const name = req.name.trim();
        const length = [...name].length;
        if (
          length < DEVICE_NAME_MIN_LENGTH ||
          length > DEVICE_NAME_MAX_LENGTH
        ) {
          throw new ConnectError('Malformed name.', Code.InvalidArgument);
        }
        r.info = withName(r.info, name);
        r.updatedAt = now(state);
      }
      // Its streams show the new name on its network too.
      for (const s of state.streams.values()) {
        if (s.deviceId !== r.id) continue;
        s.info = withName(s.info, r.info?.name ?? '');
        publishPresence(state, s);
      }
      publishAccount(state, caller.user.id);
      return deviceView(state, r);
    },

    async deleteDevice(req, ctx) {
      const caller = await accountCaller(state, ctx.requestHeader);
      accountDevice(state, caller.user.id, req.id);
      state.devices.delete(req.id);
      publishAccount(state, caller.user.id);
      return {};
    },
  };
}
