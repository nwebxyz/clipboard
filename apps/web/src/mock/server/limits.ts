import { clone, create } from '@bufbuild/protobuf';
import { durationFromMs } from '@bufbuild/protobuf/wkt';
import {
  CLIPBOARD_IDLE_TTL,
  CLIPBOARD_MAX_ITEMS,
  CLIPBOARD_MAX_LIFETIME,
  CLIPBOARD_MAX_UPLOADED_ITEMS,
  KiB,
  PRESENCE_TTL,
  SUGGESTED_HOSTED_TIER_LIMITS,
  type TierLimits,
  type TierName,
} from '@clipboard/config';
import { Code } from '@connectrpc/connect';
import {
  Clipboard_State,
  ClipboardError_Reason,
  type Event_Limits,
  Event_LimitsSchema,
  Tier,
} from '@clipboard/proto-gen';
import type { LoginUser } from '../../client/login';
import type { Caller } from './callers';
import type { MockServerOptions } from './index';
import { clipboardError } from './lifecycle';
import type { OpenStream, ServerState } from './state';
import { countsTowardLimit } from './views';

/*
 * The mock's configuration defaults, all from @clipboard/config: the
 * documented defaults, with the suggested hosted values where they differ
 * (the tier table here, LIMIT_<TIER>_MAX_DEVICES in devices.ts). They are the
 * mock's options, not the app's: the app reads limits only from the stream's
 * Limits event. Only the mock storage's own pace is the mock's: small parts,
 * each taking a moment, so progress bars move.
 *
 * Also the clipboard limit itself: how many clipboards a caller is in.
 */

/**
 * The mock storage's part size, in place of ITEM_PART_SIZE (mock only: below
 * the 5 MiB S3 needs). An item too large for ITEM_MAX_PARTS of them gets
 * parts just large enough instead (items.ts).
 */
const MOCK_PART_SIZE = 256 * KiB;
/** The mock storage's delay per 256 KiB transferred. */
const MOCK_STORAGE_DELAY_MS = 200;

function limits(tier: TierLimits): Event_Limits {
  return create(Event_LimitsSchema, {
    maxItemSize: BigInt(tier.maxItemSize),
    clipboardMaxDevices: tier.clipboardMaxDevices,
    maxClipboards: tier.maxClipboards,
    clipboardMaxItems: CLIPBOARD_MAX_ITEMS,
    clipboardMaxUploadedItems: CLIPBOARD_MAX_UPLOADED_ITEMS,
  });
}

export function defaultOptions(): Omit<MockServerOptions, 'clock'> {
  return {
    idleTtlMs: CLIPBOARD_IDLE_TTL,
    lifetimeMs: CLIPBOARD_MAX_LIFETIME,
    presenceTtlMs: PRESENCE_TTL,
    partSize: MOCK_PART_SIZE,
    storageDelayMs: MOCK_STORAGE_DELAY_MS,
    limits: {
      anonymous: limits(SUGGESTED_HOSTED_TIER_LIMITS.anonymous),
      free: limits(SUGGESTED_HOSTED_TIER_LIMITS.free),
      paid: limits(SUGGESTED_HOSTED_TIER_LIMITS.paid),
    },
  };
}

/** The tier a caller's limits come from: anonymous without a login. */
export function tierOf(user: LoginUser | null): TierName {
  if (user === null) {
    return 'anonymous';
  }
  return user.tier === Tier.PAID ? 'paid' : 'free';
}

export const TIER_ENUM: Record<TierName, Tier> = {
  anonymous: Tier.ANONYMOUS,
  free: Tier.FREE,
  paid: Tier.PAID,
};

/**
 * The Limits event for a caller of `tier`, with `create_disabled` and what a
 * login would allow for anonymous callers, and the presence TTL.
 */
export function limitsFor(
  opts: MockServerOptions,
  tier: TierName,
): Event_Limits {
  const l = clone(Event_LimitsSchema, opts.limits[tier]);
  l.createDisabled = tier === 'anonymous' && opts.createDisabled === true;
  l.presenceTtl = durationFromMs(opts.presenceTtlMs);
  // The mock's login is always there, and its user on the free tier (user.ts).
  const max = l.maxItemSize;
  const loggedIn = opts.limits.free.maxItemSize;
  if (
    tier === 'anonymous' &&
    max !== undefined &&
    loggedIn !== undefined &&
    loggedIn > max
  ) {
    l.loginMaxItemSize = loggedIn;
  }
  return l;
}

/** The open clipboards the caller is in, for LIMIT_<TIER>_MAX_CLIPBOARDS. */
export function clipboardsOf(
  state: ServerState,
  caller: Caller,
  stream: OpenStream,
): ReadonlySet<string> {
  // Anonymous: what this stream owns or holds an entry in.
  if (caller.user === null) {
    return stream.clipboardIds;
  }
  // Signed in: distinct clipboards on the account, owned, joined or waiting.
  const userId = caller.user.id;
  const ids = new Set<string>();
  for (const { record, members } of state.clipboards.values()) {
    if (record.state !== Clipboard_State.OPEN) {
      continue;
    }
    const joined = members.some(
      (m) => m.userId === userId && countsTowardLimit(m),
    );
    if (record.ownerUserId === userId || joined) {
      ids.add(record.id);
    }
  }
  return ids;
}

/**
 * Refuses a caller already in as many clipboards as its tier allows. Joining
 * `clipboardId` doesn't count again when the caller is in it already (a
 * clipboard several of a user's devices are in counts once).
 */
export function assertUnderClipboardLimit(
  state: ServerState,
  caller: Caller,
  stream: OpenStream,
  clipboardId?: string,
): void {
  const max = state.opts.limits[caller.tier].maxClipboards;
  if (max === undefined) {
    return;
  }
  const ids = clipboardsOf(state, caller, stream);
  if (clipboardId !== undefined && ids.has(clipboardId)) {
    return;
  }
  if (ids.size >= max) {
    throw clipboardError(
      Code.ResourceExhausted,
      ClipboardError_Reason.CLIPBOARD_LIMIT,
      "You're already in as many clipboards as you can be.",
    );
  }
}
