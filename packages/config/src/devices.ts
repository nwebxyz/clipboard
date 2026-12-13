import type { TierName } from './tiers.js';
import { type Milliseconds, MINUTE } from './units.js';

/*
 * Devices and presence (docs/devices.md, its configuration table).
 */

/**
 * How long a device stays online after its last heartbeat. The stream's
 * Limits event carries the API's value; a client uses this one until then.
 */
export const PRESENCE_TTL: Milliseconds = MINUTE;

/**
 * LIMIT_<TIER>_MAX_DEVICES: registered devices per account, the suggested
 * hosted values (the open-source default is unlimited). Anonymous devices
 * aren't registered.
 */
export const SUGGESTED_HOSTED_MAX_DEVICES: Readonly<
  Record<Exclude<TierName, 'anonymous'>, number>
> = {
  free: 20,
  paid: 100,
};
