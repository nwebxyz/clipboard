import { create } from '@bufbuild/protobuf';
import {
  type PublicDeviceService,
  type UpdatePresenceRequest,
  type UpdatePresenceResponse,
  UpdatePresenceResponseSchema,
} from '@clipboard/proto-gen';
import type { HandlerContext, ServiceImpl } from '@connectrpc/connect';
import { PublicHandler } from '../../auth/handlers';
import { topics } from '../../stores/events';
import type { ServiceDeps } from '..';
import { registeredDevice } from './check';
import { checkedInfo } from './validate';

/*
 * What an unregistered device shows on its open streams (docs/devices.md,
 * "Renaming"). A registered device renames itself with UpdateDevice.
 */
export class Public_Device
  extends PublicHandler
  implements ServiceImpl<typeof PublicDeviceService>
{
  constructor(private readonly deps: ServiceDeps) {
    super();
  }

  async updatePresence(
    request: UpdatePresenceRequest,
    ctx: HandlerContext,
  ): Promise<UpdatePresenceResponse> {
    const caller = this.caller(ctx);
    const info = checkedInfo(request.info);
    if (registeredDevice(ctx) !== undefined) {
      return create(UpdatePresenceResponseSchema);
    }

    // Only the streams opened under the same login: a call made signed out
    // never changes what a signed-in tab of the same browser shows.
    const groups = new Set<string>();
    for (const stream of await this.deps.presence.listDevice(
      caller.device.id,
    )) {
      if (stream.userId !== caller.user?.id) {
        continue;
      }
      const updated = await this.deps.presence.update(stream.streamId, (r) => {
        r.info = info;
      });
      if (updated !== undefined) {
        groups.add(updated.publicIp);
      }
    }
    await Promise.all(
      [...groups].map((g) => this.deps.events.publish(topics.ip(g))),
    );
    return create(UpdatePresenceResponseSchema);
  }
}
