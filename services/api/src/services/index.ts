import type { ServerConfig } from '@clipboard/config/server';
import { AuthDeviceService, PublicDeviceService } from '@clipboard/proto-gen';
import type { Services } from '../server/routes';
import type { DeviceStore } from '../stores/devices';
import type { EventBus } from '../stores/events';
import type { PresenceStore } from '../stores/presence';
import { Auth_Device } from './device/Auth_Device';
import { Public_Device } from './device/Public_Device';

/*
 * Every service the API serves. Each domain adds its handlers here:
 * `Public_<Domain>.ts` (extends PublicHandler) under `public`,
 * `Auth_<Domain>.ts` (extends AuthHandler) under `auth`.
 */

/** What the handlers are built from: config and store interfaces only. */
export interface ServiceDeps {
  readonly config: ServerConfig;
  readonly presence: PresenceStore;
  readonly events: EventBus;
  /** null with login off: there's no database. */
  readonly devices: DeviceStore | null;
}

export function createServices(deps: ServiceDeps): Services {
  const { devices } = deps;
  return {
    public: [{ service: PublicDeviceService, impl: new Public_Device(deps) }],
    auth:
      devices === null
        ? []
        : [
            {
              service: AuthDeviceService,
              impl: new Auth_Device({ ...deps, devices }),
            },
          ],
  };
}
