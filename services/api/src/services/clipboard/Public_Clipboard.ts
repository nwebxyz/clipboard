import { create } from '@bufbuild/protobuf';
import { timestampFromMs, timestampMs } from '@bufbuild/protobuf/wkt';
import { SIGNATURE_MAX_SIZE } from '@clipboard/config';
import {
  type AcceptJoinRequest,
  AccessError_Reason,
  type AnswerJoinRequest,
  type Clipboard,
  Clipboard_CloseReason,
  Clipboard_KeyAlgorithm,
  Clipboard_State,
  ClipboardRecordSchema,
  type CloseClipboardRequest,
  type CreateClipboardCodeRequest,
  type CreateClipboardRequest,
  type DeclineJoinRequest,
  type ExtendClipboardRequest,
  type InviteDeviceRequest,
  type LeaveClipboardsRequest,
  type LeaveClipboardsResponse,
  LeaveClipboardsResponseSchema,
  type LookupClipboardRequest,
  type PresenceRecord,
  type PublicClipboardService,
  type RemoveMemberRequest,
  type RequestJoinRequest,
  type RevealJoinRequest,
} from '@clipboard/proto-gen';
import { nextIdleExpiryMs } from '@clipboard/protocol';
import {
  Code,
  ConnectError,
  type HandlerContext,
  type ServiceImpl,
} from '@connectrpc/connect';
import type { PublicCaller } from '../../auth/caller';
import { PublicHandler } from '../../auth/handlers';
import { accessError, invalidArgument, unavailable } from '../../errors';
import type { StoredClipboard } from '../../stores/clipboards';
import { topics } from '../../stores/events';
import { isStreamId } from '../stream/streamId';
import {
  assertOpen,
  assertOwnerTab,
  type ClipboardDeps,
  ClipboardDomain,
  TIERS,
  tabOf,
} from './domain';
import { notOwner } from './errors';
import { Joining } from './joining';
import { close, isId, memberLeaves, newId, ownerLeaves, touch } from './rules';
import { closedStub } from './views';

/*
 * PublicClipboardService (docs/clipboards.md): starting a clipboard,
 * extending it, a new code, closing and leaving; and joining
 * (docs/joining.md), in joining.ts. A clipboard belongs to the tab whose
 * stream started it: every owner call names that stream.
 */

/** X25519 public keys are 32 bytes: the algorithm fixes it, not a contract. */
const X25519_PUBLIC_KEY_BYTES = 32;

export class Public_Clipboard
  extends PublicHandler
  implements ServiceImpl<typeof PublicClipboardService>
{
  private readonly domain: ClipboardDomain;
  private readonly joining: Joining;

  constructor(private readonly deps: ClipboardDeps) {
    super();
    this.domain = new ClipboardDomain(deps);
    this.joining = new Joining(this.domain);
  }

  async createClipboard(
    request: CreateClipboardRequest,
    ctx: HandlerContext,
  ): Promise<Clipboard> {
    const caller = this.caller(ctx);
    const { config, clipboards, codes } = this.deps;
    if (caller.user === undefined && config.anonymousCreateDisabled) {
      throw accessError(AccessError_Reason.LOGIN_REQUIRED);
    }
    if (
      request.ownerKeyAlgorithm !== Clipboard_KeyAlgorithm.X25519 ||
      request.ownerPublicKey.length !== X25519_PUBLIC_KEY_BYTES
    ) {
      throw invalidArgument(
        'The owner key must be a 32-byte X25519 public key.',
      );
    }
    if ((request.ownerKeySignature?.length ?? 0) > SIGNATURE_MAX_SIZE) {
      throw invalidArgument(
        `The owner key signature can be at most ${SIGNATURE_MAX_SIZE} bytes.`,
      );
    }
    const stream = await this.domain.stream(caller, request.streamId);

    const now = Date.now();
    const id = newId();
    const maxExpiresAt = now + config.clipboards.maxLifetime;
    // The clipboard limit first, then the code limit: a call refused at the
    // clipboard limit uses no code.
    const freeSlot = await this.domain.takeSlot(
      caller,
      stream,
      id,
      maxExpiresAt,
    );
    let code: string | undefined;
    try {
      await this.domain.countCode(caller);
      code = await this.domain.claimCode(id, maxExpiresAt);
      const tier = config.tiers[caller.tier];
      const record = create(ClipboardRecordSchema, {
        id,
        code,
        owner: {
          deviceId: caller.device.id,
          ...(stream.info === undefined ? {} : { info: stream.info }),
        },
        ownerPublicKey: request.ownerPublicKey,
        ownerKeyAlgorithm: request.ownerKeyAlgorithm,
        state: Clipboard_State.OPEN,
        onAccount: caller.user !== undefined,
        ...(tier.clipboardMaxDevices === null
          ? {}
          : { maxDevices: tier.clipboardMaxDevices }),
        idleExpiresAt: timestampFromMs(
          nextIdleExpiryMs(now, config.clipboards.idleTtl, maxExpiresAt),
        ),
        maxExpiresAt: timestampFromMs(maxExpiresAt),
        createdAt: timestampFromMs(now),
        ownerStreamId: stream.streamId,
        ...(caller.user === undefined ? {} : { ownerUserId: caller.user.id }),
        ownerTier: TIERS[caller.tier],
        updatedAt: timestampFromMs(now),
        ...(request.ownerKeySignature === undefined
          ? {}
          : { ownerKeySignature: request.ownerKeySignature }),
      });
      // A random 128-bit ID is never taken.
      if (!(await clipboards.create(record))) {
        throw unavailable();
      }
      const clipboard: StoredClipboard = { record, members: [] };
      await this.domain.publish(clipboard);
      return await this.ownView(clipboard, stream);
    } catch (err) {
      await Promise.allSettled([
        freeSlot(),
        ...(code === undefined ? [] : [codes.release(code, id)]),
      ]);
      throw err;
    }
  }

  async extendClipboard(
    request: ExtendClipboardRequest,
    ctx: HandlerContext,
  ): Promise<Clipboard> {
    const caller = this.caller(ctx);
    const stream = await this.domain.stream(caller, request.streamId);
    const { clipboard } = await this.domain.change(request.id, (c, now) => {
      assertOwnerTab(c, stream);
      assertOpen(c);
      touch(c, now, this.deps.config.clipboards.idleTtl);
    });
    return this.ownView(clipboard, stream);
  }

  async createClipboardCode(
    request: CreateClipboardCodeRequest,
    ctx: HandlerContext,
  ): Promise<Clipboard> {
    const caller = this.caller(ctx);
    const stream = await this.domain.stream(caller, request.streamId);
    const current = await this.domain.load(request.id);
    assertOwnerTab(current, stream);
    assertOpen(current);
    // Counted once the call is known to come from the owner tab.
    await this.domain.countCode(caller);
    const max = current.record.maxExpiresAt;
    const code = await this.domain.claimCode(
      request.id,
      max === undefined ? Date.now() : timestampMs(max),
    );
    let done;
    try {
      done = await this.domain.change(request.id, (c) => {
        assertOwnerTab(c, stream);
        assertOpen(c);
        const old = c.record.code;
        c.record.code = code;
        return old;
      });
    } catch (err) {
      await this.deps.codes.release(code, request.id);
      throw err;
    }
    // The old code stops working at once and cools down.
    await this.deps.codes.retire(
      done.result,
      request.id,
      Date.now() + this.deps.config.clipboards.codeCooldown,
    );
    return this.ownView(done.clipboard, stream);
  }

  async closeClipboard(
    request: CloseClipboardRequest,
    ctx: HandlerContext,
  ): Promise<Clipboard> {
    const caller = this.caller(ctx);
    const stream = await this.domain.stream(caller, request.streamId);
    const { clipboard } = await this.domain.change(request.id, (c, now) => {
      const r = c.record;
      let reason: Clipboard_CloseReason;
      if (r.ownerStreamId === stream.streamId) {
        reason = Clipboard_CloseReason.BY_OWNER;
      } else if (
        r.onAccount &&
        caller.user !== undefined &&
        r.ownerUserId === caller.user.id
      ) {
        reason = Clipboard_CloseReason.FROM_ACCOUNT;
      } else {
        throw notOwner();
      }
      assertOpen(c);
      close(c, reason, now);
    });
    // Never someone else's view: a tab that doesn't see it gets the stub.
    return (
      (await this.domain.view(clipboard, tabOf(stream))) ??
      closedStub(clipboard.record.id)
    );
  }

  async leaveClipboards(
    request: LeaveClipboardsRequest,
    ctx: HandlerContext,
  ): Promise<LeaveClipboardsResponse> {
    const caller = this.caller(ctx);
    checkClipboardCount(this.deps, caller, request.clipboardIds);
    // The stream may be gone already: an inactive tab can leave too. Only
    // the device is checked; what a tab owns or holds is named by its stream.
    const streamId = request.streamId;
    if (!isStreamId(streamId)) {
      return create(LeaveClipboardsResponseSchema);
    }
    const deviceId = caller.device.id;
    await Promise.all(
      [...new Set(request.clipboardIds)].filter(isId).map(async (id) => {
        try {
          await this.domain.change(id, (c, now) => {
            if (c.record.state !== Clipboard_State.OPEN) {
              return;
            }
            const r = c.record;
            if (
              r.ownerStreamId === streamId &&
              r.owner?.deviceId === deviceId &&
              r.ownerLeftAt === undefined
            ) {
              ownerLeaves(c, now);
            } else {
              memberLeaves(c, streamId, deviceId, now);
            }
          });
        } catch (err) {
          // One it no longer knows has nothing to leave.
          if (ConnectError.from(err).code !== Code.NotFound) {
            throw err;
          }
        }
      }),
    );
    if (request.tabClosing) {
      await this.takeOffline(deviceId, streamId);
    }
    return create(LeaveClipboardsResponseSchema);
  }

  /**
   * A closing tab's stream is over, whether or not the API ever sees its
   * connection close: its record goes, and the devices that list it hear. The
   * stream ends itself at its next refresh, which finds no record.
   */
  private async takeOffline(deviceId: string, streamId: string): Promise<void> {
    const { presence, events } = this.deps;
    if ((await presence.get(streamId))?.deviceId !== deviceId) {
      return;
    }
    const record = await presence.remove(streamId);
    if (record === undefined) {
      return;
    }
    await Promise.all([
      events.publish(topics.ip(record.publicIp)),
      ...(record.userId === undefined
        ? []
        : [events.publish(topics.user(record.userId))]),
    ]);
  }

  // ── Joining (docs/joining.md) ──────────────────────────────────────────

  lookupClipboard(
    request: LookupClipboardRequest,
    ctx: HandlerContext,
  ): Promise<Clipboard> {
    return this.joining.lookupClipboard(this.caller(ctx), request);
  }

  requestJoin(
    request: RequestJoinRequest,
    ctx: HandlerContext,
  ): Promise<Clipboard> {
    return this.joining.requestJoin(this.caller(ctx), request);
  }

  answerJoin(
    request: AnswerJoinRequest,
    ctx: HandlerContext,
  ): Promise<Clipboard> {
    return this.joining.answerJoin(this.caller(ctx), request);
  }

  revealJoin(
    request: RevealJoinRequest,
    ctx: HandlerContext,
  ): Promise<Clipboard> {
    return this.joining.revealJoin(this.caller(ctx), request);
  }

  inviteDevice(
    request: InviteDeviceRequest,
    ctx: HandlerContext,
  ): Promise<Clipboard> {
    return this.joining.inviteDevice(this.caller(ctx), request);
  }

  acceptJoin(
    request: AcceptJoinRequest,
    ctx: HandlerContext,
  ): Promise<Clipboard> {
    return this.joining.acceptJoin(this.caller(ctx), request);
  }

  declineJoin(
    request: DeclineJoinRequest,
    ctx: HandlerContext,
  ): Promise<Clipboard> {
    return this.joining.declineJoin(this.caller(ctx), request);
  }

  removeMember(
    request: RemoveMemberRequest,
    ctx: HandlerContext,
  ): Promise<Clipboard> {
    return this.joining.removeMember(this.caller(ctx), request);
  }

  /** The clipboard as the calling owner tab sees it. */
  private async ownView(
    clipboard: StoredClipboard,
    stream: PresenceRecord,
  ): Promise<Clipboard> {
    return (
      (await this.domain.view(clipboard, tabOf(stream))) ??
      closedStub(clipboard.record.id)
    );
  }
}

/** A list of clipboards is at most the caller's clipboard limit long. */
export function checkClipboardCount(
  deps: ClipboardDeps,
  caller: PublicCaller,
  ids: readonly string[],
): void {
  const max = deps.config.tiers[caller.tier].maxClipboards;
  if (max !== null && ids.length > max) {
    throw invalidArgument('Too many clipboards for this account.');
  }
}
