import { clone, create } from '@bufbuild/protobuf';
import { durationFromMs } from '@bufbuild/protobuf/wkt';
import { PRESENCE_TTL } from '@clipboard/config';
import { Code } from '@connectrpc/connect';
import {
  Clipboard_State,
  ClipboardError_Reason,
  type Event_Limits,
  Event_LimitsSchema,
  Tier,
} from '@clipboard/proto-gen';
import type { LoginUser } from '../../client/login.js';
import type { Caller } from './callers.js';
import type { MockServerOptions } from './index.js';
import { clipboardError } from './lifecycle.js';
import type { OpenStream, ServerState } from './state.js';
import { countsTowardLimit } from './views.js';

/*
 * The mock's configuration defaults: the "Suggested hosted value" columns of
 * docs/configuration.md (tiers, CLIPBOARD_IDLE_TTL, CLIPBOARD_MAX_LIFETIME) and
 * docs/items.md (CLIPBOARD_MAX_ITEMS, CLIPBOARD_MAX_UPLOADED_ITEMS, ITEM_*) and
 * docs/joining.md (CLIPBOARD_MAX_PENDING) and docs/devices.md
 * (LIMIT_<TIER>_MAX_DEVICES). Sizes are in
 * powers of 1024, as docs/items.md says. They are the mock's options, not the
 * app's: the app reads limits only from the stream's Limits event.
 *
 * Also the clipboard limit itself: how many clipboards a caller is in.
 */

export type TierName = 'anonymous' | 'free' | 'paid';

const MiB = 1024n * 1024n;
const MINUTE = 60_000;

/** LIMIT_<TIER>_MAX_DEVICES: registered devices per account (docs/devices.md). */
export const MAX_DEVICES = { free: 20, paid: 100 } as const;

/** Waiting and recently ended join entries a clipboard holds (docs/joining.md). */
export const CLIPBOARD_MAX_PENDING = 20;

/** Items per uploader in one clipboard at once, and ever (docs/items.md). */
export const CLIPBOARD_MAX_ITEMS = 100;
const CLIPBOARD_MAX_UPLOADED_ITEMS = 300;

/** An item's encrypted header, at most, and how long its URLs are valid. */
export const ITEM_HEADER_MAX_SIZE = 8 * 1024;
export const ITEM_UPLOAD_URL_TTL_MS = 15 * MINUTE;
export const ITEM_DOWNLOAD_URL_TTL_MS = 5 * MINUTE;

function limits(
  maxItemSize: bigint,
  clipboardMaxDevices: number,
  maxClipboards: number,
): Event_Limits {
  return create(Event_LimitsSchema, {
    maxItemSize,
    clipboardMaxDevices,
    maxClipboards,
    clipboardMaxItems: CLIPBOARD_MAX_ITEMS,
    clipboardMaxUploadedItems: CLIPBOARD_MAX_UPLOADED_ITEMS,
  });
}

export function defaultOptions(): Omit<MockServerOptions, 'clock'> {
  return {
    idleTtlMs: 10 * MINUTE,
    lifetimeMs: 24 * 60 * MINUTE,
    presenceTtlMs: PRESENCE_TTL,
    // The spec's mock storage: 256 KB parts, each taking a moment, so
    // progress bars move.
    partSize: 256 * 1024,
    storageDelayMs: 200,
    limits: {
      anonymous: limits(10n * MiB, 3, 1),
      free: limits(100n * MiB, 10, 10),
      paid: limits(1024n * 1024n * MiB, 1000, 100),
    },
  };
}

/** The tier a caller's limits come from: anonymous without a login. */
export function tierOf(user: LoginUser | null): TierName {
  if (user === null) return 'anonymous';
  return user.tier === Tier.PAID ? 'paid' : 'free';
}

export const TIER_ENUM: Record<TierName, Tier> = {
  anonymous: Tier.ANONYMOUS,
  free: Tier.FREE,
  paid: Tier.PAID,
};

/**
 * The Limits event for a caller of `tier`, with `create_disabled` for
 * anonymous callers and the presence TTL.
 */
export function limitsFor(
  opts: MockServerOptions,
  tier: TierName,
): Event_Limits {
  const l = clone(Event_LimitsSchema, opts.limits[tier]);
  l.createDisabled = tier === 'anonymous' && opts.createDisabled === true;
  l.presenceTtl = durationFromMs(opts.presenceTtlMs);
  return l;
}

/** The open clipboards the caller is in, for LIMIT_<TIER>_MAX_CLIPBOARDS. */
export function clipboardsOf(
  state: ServerState,
  caller: Caller,
  stream: OpenStream,
): ReadonlySet<string> {
  // Anonymous: what this stream owns or holds an entry in.
  if (caller.user === null) return stream.clipboardIds;
  // Signed in: distinct clipboards on the account, owned, joined or waiting.
  const userId = caller.user.id;
  const ids = new Set<string>();
  for (const { record, members } of state.clipboards.values()) {
    if (record.state !== Clipboard_State.OPEN) continue;
    const joined = members.some(
      (m) => m.userId === userId && countsTowardLimit(m),
    );
    if (record.ownerUserId === userId || joined) ids.add(record.id);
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
  if (max === undefined) return;
  const ids = clipboardsOf(state, caller, stream);
  if (clipboardId !== undefined && ids.has(clipboardId)) return;
  if (ids.size >= max) {
    throw clipboardError(
      Code.ResourceExhausted,
      ClipboardError_Reason.CLIPBOARD_LIMIT,
      "You're already in as many clipboards as you can be.",
    );
  }
}
