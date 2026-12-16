import type { UserStore } from '../stores/users';

/*
 * The durable store of signed-in users' data (DATABASE_DRIVER: postgres or
 * mongodb). With login off the API opens none. CB-6 adds its DeviceStore here.
 */
export interface Database {
  readonly users: UserStore;
  close(): Promise<void>;
}
