import { create } from '@bufbuild/protobuf';
import { durationFromMs } from '@bufbuild/protobuf/wkt';
import type { ServerConfig } from '@clipboard/config/server';
import { type Event_Limits, Event_LimitsSchema } from '@clipboard/proto-gen';
import type { PublicCaller } from '../../auth/caller';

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
  return create(Event_LimitsSchema, {
    maxItemSize: BigInt(tier.maxItemSize),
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
