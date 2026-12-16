import type { TierName } from './tiers';
import { type Milliseconds, MINUTE } from './units';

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
 * hosted values (the open-source defaults are 10 for free accounts and
 * unlimited for paid ones). Anonymous devices aren't registered.
 */
export const SUGGESTED_HOSTED_MAX_DEVICES: Readonly<
  Record<Exclude<TierName, 'anonymous'>, number>
> = {
  free: 10,
  paid: 100,
};
