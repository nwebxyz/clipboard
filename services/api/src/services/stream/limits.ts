import { create } from '@bufbuild/protobuf';
import { durationFromMs } from '@bufbuild/protobuf/wkt';
import type { ServerConfig } from '@clipboard/config/server';
import { type Event_Limits, Event_LimitsSchema } from '@clipboard/proto-gen';
import type { PublicCaller } from '../../auth/caller';

/**
 * The largest item an anonymous caller could upload once logged in: the tier
 * a new user gets has it. Undefined when logging in wouldn't raise the limit:
 * login is off, the tiers allow the same, or the caller is logged in already.
 */
function loginMaxItemSizeFor(
  config: ServerConfig,
  caller: PublicCaller,
): number | undefined {
  if (caller.tier !== 'anonymous' || config.auth.provider === 'none') {
    return undefined;
  }
  const { maxItemSize } = config.tiers[config.defaultTier];
  return maxItemSize > config.tiers.anonymous.maxItemSize
    ? maxItemSize
    : undefined;
}

/**
 * `Event.Limits`, sent right after `Connected`: the caller's tier limits, so
 * the client checks before it starts. The API still enforces each one itself.
 * A limit that's unlimited is left out.
 */
export function limitsFor(
  config: ServerConfig,
  caller: PublicCaller,
): Event_Limits {
  const tier = config.tiers[caller.tier];
  const loginMaxItemSize = loginMaxItemSizeFor(config, caller);
  return create(Event_LimitsSchema, {
    maxItemSize: BigInt(tier.maxItemSize),
    ...(loginMaxItemSize === undefined
      ? {}
      : { loginMaxItemSize: BigInt(loginMaxItemSize) }),
    ...(tier.maxClipboards === null
      ? {}
      : { maxClipboards: tier.maxClipboards }),
    ...(tier.clipboardMaxDevices === null
      ? {}
      : { clipboardMaxDevices: tier.clipboardMaxDevices }),
    clipboardMaxItems: config.items.maxItems,
    clipboardMaxUploadedItems: config.items.maxUploadedItems,
    createDisabled:
      config.anonymousCreateDisabled && caller.tier === 'anonymous',
    presenceTtl: durationFromMs(config.presence.ttl),
  });
}
