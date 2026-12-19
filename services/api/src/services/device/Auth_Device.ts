import { create } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import {
  type AuthDeviceService,
  type CreateDeviceRequest,
  type DeleteDeviceRequest,
  DeleteDeviceResponseSchema,
  type Device,
  DeviceError_Reason,
  type DeviceInfo,
  type DeviceRecord,
  DeviceRecordSchema,
  DevicesResponseSchema,
  type UpdateDeviceRequest,
} from '@clipboard/proto-gen';
import {
  Code,
  ConnectError,
  type HandlerContext,
  type ServiceImpl,
} from '@connectrpc/connect';
import { AuthHandler } from '../../auth/handlers';
import { deviceError } from '../../errors';
import type { DeviceStore } from '../../stores/devices';
import { topics } from '../../stores/events';
import type { ServiceDeps } from '..';
import { registeredDevice } from './check';
import {
  checkedInfo,
  checkedName,
  checkedTargetId,
  checkSigningKey,
} from './validate';
import { toDevice } from './view';

/*
 * "My devices" (docs/devices.md, "Logging in and out" and "Renaming"): the
 * signed-in account's registered devices in the database. The device check
 * has already refused a caller whose device belongs to another account, and
 * kept the caller's own record.
 */

const notFound = () =>
  new ConnectError('No such device on this account.', Code.NotFound);

export class Auth_Device
  extends AuthHandler
  implements ServiceImpl<typeof AuthDeviceService>
{
  private readonly devices: DeviceStore;

  constructor(private readonly deps: ServiceDeps & { devices: DeviceStore }) {
    super();
    this.devices = deps.devices;
  }

  async createDevice(
    request: CreateDeviceRequest,
    ctx: HandlerContext,
  ): Promise<Device> {
    const caller = this.caller(ctx);
    const info = checkedInfo(request.info);
    checkSigningKey(request.signingAlgorithm, request.signingPublicKey);

    const existing = registeredDevice(ctx);
    if (existing !== undefined) {
      return this.again(existing, request, info);
    }

    // Not atomic, on purpose: a burst of parallel calls can go over the limit.
    const limit = this.deps.config.maxDevices[caller.tier];
    if (
      limit !== null &&
      (await this.devices.countByUser(caller.user.id)) >= limit
    ) {
      throw deviceError(
        Code.ResourceExhausted,
        DeviceError_Reason.DEVICE_LIMIT,
        'This account has too many devices.',
      );
    }
    const now = timestampFromDate(new Date());
    const { created, record } = await this.devices.create(
      create(DeviceRecordSchema, {
        id: caller.device.id,
        userId: caller.user.id,
        info,
        signingPublicKey: request.signingPublicKey,
        signingAlgorithm: request.signingAlgorithm,
        createdAt: now,
        updatedAt: now,
      }),
    );
    if (!created) {
      // A parallel call for the same device got there first.
      if (record.userId !== caller.user.id) {
        throw deviceError(
          Code.PermissionDenied,
          DeviceError_Reason.REGISTERED_TO_ANOTHER_USER,
          'This device is registered to another account.',
        );
      }
      return this.again(record, request, info);
    }
    await this.deps.events.publish(topics.user(caller.user.id));
    return this.view(record);
  }

  async getDevices(_request: unknown, ctx: HandlerContext) {
    const caller = this.caller(ctx);
    const records = await this.devices.listByUser(caller.user.id);
    const online = await this.deps.presence.onlineDevices(
      records.map((r) => r.id),
    );
    return create(DevicesResponseSchema, {
      devices: records.map((r) => toDevice(r, online.has(r.id))),
    });
  }

  async updateDevice(
    request: UpdateDeviceRequest,
    ctx: HandlerContext,
  ): Promise<Device> {
    const caller = this.caller(ctx);
    const id = checkedTargetId(request.id);
    if (request.name === undefined) {
      const record = await this.devices.get(id);
      if (record?.userId !== caller.user.id) {
        throw notFound();
      }
      return this.view(record);
    }
    const name = checkedName(request.name);
    const record = await this.devices.rename(
      caller.user.id,
      id,
      name,
      new Date(),
    );
    if (record === undefined) {
      throw notFound();
    }

    // Every open tab of the device shows the new name.
    const groups = new Set<string>();
    for (const stream of await this.deps.presence.listDevice(id)) {
      const updated = await this.deps.presence.update(stream.streamId, (r) => {
        if (r.info !== undefined) {
          r.info.name = name;
        }
      });
      if (updated !== undefined) {
        groups.add(updated.publicIp);
      }
    }
    await Promise.all([
      this.deps.events.publish(topics.user(caller.user.id)),
      ...[...groups].map((g) => this.deps.events.publish(topics.ip(g))),
    ]);
    return toDevice(record, groups.size > 0);
  }

  async deleteDevice(request: DeleteDeviceRequest, ctx: HandlerContext) {
    const caller = this.caller(ctx);
    const id = checkedTargetId(request.id);
    if (!(await this.devices.remove(caller.user.id, id))) {
      throw notFound();
    }
    // The device's open streams stay open: it's simply unregistered now.
    await this.deps.events.publish(topics.user(caller.user.id));
    return create(DeleteDeviceResponseSchema);
  }

  /** CreateDevice for a device this account already registered. */
  private async again(
    record: DeviceRecord,
    request: CreateDeviceRequest,
    info: DeviceInfo,
  ): Promise<Device> {
    if (
      record.signingAlgorithm !== request.signingAlgorithm ||
      !sameBytes(record.signingPublicKey, request.signingPublicKey)
    ) {
      throw deviceError(
        Code.FailedPrecondition,
        DeviceError_Reason.SIGNING_KEY_CHANGED,
        'This device was registered with another signing key.',
      );
    }
    // Type, OS and client may change (a browser update). The store keeps the
    // name: it's the user's, and changes only through UpdateDevice.
    const refreshed = await this.devices.refreshInfo(
      record.id,
      info,
      new Date(),
    );
    return this.view(refreshed ?? record);
  }

  private async view(record: DeviceRecord): Promise<Device> {
    const online = await this.deps.presence.onlineDevices([record.id]);
    return toDevice(record, online.has(record.id));
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}
