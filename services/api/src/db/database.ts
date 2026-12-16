import type { DeviceStore } from '../stores/devices';
import type { UserStore } from '../stores/users';

/*
 * The durable store of signed-in users' data (DATABASE_DRIVER: postgres or
 * mongodb). With login off the API opens none.
 */
export interface Database {
  readonly users: UserStore;
  readonly devices: DeviceStore;
  close(): Promise<void>;
}
