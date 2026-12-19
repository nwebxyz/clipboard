import type { ServerConfig } from '@clipboard/config/server';
import {
  AuthDeviceService,
  PublicClipboardService,
  PublicDeviceService,
  PublicItemService,
  PublicStreamService,
} from '@clipboard/proto-gen';
import type { Services } from '../server/routes';
import type { DeviceStore } from '../stores/devices';
import type { ClipboardDeps } from './clipboard/domain';
import { Public_Clipboard } from './clipboard/Public_Clipboard';
import { Auth_Device } from './device/Auth_Device';
import { Public_Device } from './device/Public_Device';
import { Public_Item } from './item/Public_Item';
import { Public_Stream } from './stream/Public_Stream';
import type { StreamRegistry } from './stream/registry';

/*
 * Every service the API serves. Each domain adds its handlers here:
 * `Public_<Domain>.ts` (extends PublicHandler) under `public`,
 * `Auth_<Domain>.ts` (extends AuthHandler) under `auth`.
 */

/**
 * What the handlers are built from: config and store interfaces only (the
 * clipboard domain's among them).
 */
export interface ServiceDeps extends ClipboardDeps {
  readonly config: ServerConfig;
  /** null with login off: there's no database. */
  readonly devices: DeviceStore | null;
  /** This instance's streams, which shutdown waits to clean up. */
  readonly streams: StreamRegistry;
}

export function createServices(deps: ServiceDeps): Services {
  const { devices } = deps;
  return {
    public: [
      { service: PublicDeviceService, impl: new Public_Device(deps) },
      { service: PublicStreamService, impl: new Public_Stream(deps) },
      { service: PublicClipboardService, impl: new Public_Clipboard(deps) },
      { service: PublicItemService, impl: new Public_Item(deps) },
    ],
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
