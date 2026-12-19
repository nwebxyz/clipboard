import { create } from '@bufbuild/protobuf';
import { timestampFromMs, timestampMs } from '@bufbuild/protobuf/wkt';
import { SIGNATURE_MAX_SIZE } from '@clipboard/config';
import { bytesEqual, commitmentMatches } from '@clipboard/crypto';
import {
  type AcceptJoinRequest,
  type AnswerJoinRequest,
  type Clipboard,
  Clipboard_KeyAlgorithm,
  type DeclineJoinRequest,
  type InviteDeviceRequest,
  type LookupClipboardRequest,
  Member_Status,
  Member_Via,
  type MemberRecord,
  MemberRecordSchema,
  MemberState,
  type PresenceRecord,
  type RemoveMemberRequest,
  type RequestJoinRequest,
  type RevealJoinRequest,
} from '@clipboard/proto-gen';
import { normalizeCode } from '@clipboard/protocol';
import { Code, ConnectError } from '@connectrpc/connect';
import type { PublicCaller } from '../../auth/caller';
import { invalidArgument, rateLimited } from '../../errors';
import type { StoredClipboard } from '../../stores/clipboards';
import {
  assertOpen,
  assertOwnerTab,
  type ClipboardDomain,
  maxExpiryOf,
  tabOf,
} from './domain';
import {
  closed,
  full,
  joinedOnAnotherTab,
  notASide,
  notInThisStep,
  notOnNetwork,
  ownerInactive,
  tooManyRequests,
  unknownCode,
  unknownMember,
} from './errors';
import {
  closeIfAbandoned,
  endEntry,
  inAccount,
  isId,
  isLive,
  isOpen,
  joinedCount,
  moveMember,
  newId,
  touch,
} from './rules';
import { closedStub, lookupView, ownerStateOf } from './views';

/*
 * Joining (docs/joining.md): LookupClipboard for a code, then the three steps
 * (RequestJoin commits to a key, AnswerJoin answers with the owner's nonce,
 * RevealJoin reveals the key), then AcceptJoin or DeclineJoin, RemoveMember,
 * and InviteDevice, whose invite comes in through RequestJoin too. Every
 * call returns the clipboard as the calling tab sees it afterwards. The API
 * never decides trust: it passes the signatures on.
 */

/** X25519 keys, SHA-256 commitments and the owner's nonce are 32 bytes: the algorithms fix it. */
const KEY_BYTES = 32;
const COMMITMENT_BYTES = 32;
const NONCE_BYTES = 32;

/** The device's open invite in a clipboard: INVITED, held by no tab yet. */
export function openInviteOf(
  c: StoredClipboard,
  deviceId: string,
): MemberRecord | undefined {
  return c.members.find(
    (m) =>
      m.deviceId === deviceId &&
      m.status === Member_Status.INVITED &&
      m.via === Member_Via.INVITE,
  );
}

function memberIn(c: StoredClipboard, id: string): MemberRecord {
  const m = c.members.find((x) => x.id === id);
  if (m === undefined) {
    throw unknownMember();
  }
  return m;
}

/** Full of joined members, not counting those in `leaving`, which are about to end. */
function isFull(
  c: StoredClipboard,
  leaving: readonly MemberRecord[] = [],
): boolean {
  const max = c.record.maxDevices;
  const ending = leaving.filter(
    (m) => m.status === Member_Status.JOINED,
  ).length;
  return max !== undefined && joinedCount(c) - ending >= max;
}

/**
 * A device may join or be invited only while the owner is active
 * (REASON_OWNER_INACTIVE, also when gone) and the clipboard isn't full
 * (REASON_FULL), not counting the joined entries in `leaving`.
 */
function assertRoomToJoin(
  c: StoredClipboard,
  live: ReadonlySet<string>,
  leaving: readonly MemberRecord[] = [],
): void {
  if (ownerStateOf(c, live) !== MemberState.ACTIVE) {
    throw ownerInactive();
  }
  if (isFull(c, leaving)) {
    throw full();
  }
}

/**
 * A new waiting entry needs a free place under CLIPBOARD_MAX_PENDING
 * (REASON_TOO_MANY_REQUESTS): every entry but a joined one holds one, an ended
 * one until it's deleted. Joined entries in `leaving` are about to end and
 * then hold one too.
 */
function assertPendingPlace(
  c: StoredClipboard,
  maxPending: number,
  leaving: readonly MemberRecord[] = [],
): void {
  const ending = leaving.filter(
    (m) => m.status === Member_Status.JOINED,
  ).length;
  const held = c.members.filter(
    (m) => m.status !== Member_Status.JOINED,
  ).length;
  if (held + ending >= maxPending) {
    throw tooManyRequests();
  }
}

/** What RequestJoin found on a clipboard: the checks, in the order the contract gives, but the clipboard limit. */
type RequestPlan =
  | { kind: 'repeat' }
  | { kind: 'invite'; invite: MemberRecord; dead: MemberRecord[] }
  | { kind: 'new'; via: Member_Via; dead: MemberRecord[] };

export class Joining {
  constructor(private readonly domain: ClipboardDomain) {}

  private get deps() {
    return this.domain.deps;
  }

  /** The clipboard as the calling tab sees it; never someone else's view. */
  private async viewFor(
    c: StoredClipboard,
    stream: PresenceRecord,
  ): Promise<Clipboard> {
    return (
      (await this.domain.view(c, tabOf(stream))) ?? closedStub(c.record.id)
    );
  }

  /** Counts a call toward RATE_LIMIT_<NAME>_PER_IP. */
  private async count(
    limit: 'lookupsPerIp' | 'joinsPerIp',
    ipGroup: string,
  ): Promise<void> {
    if (!(await this.deps.rateLimiter.consume(limit, ipGroup))) {
      throw rateLimited();
    }
  }

  async lookupClipboard(
    caller: PublicCaller,
    request: LookupClipboardRequest,
  ): Promise<Clipboard> {
    const code = normalizeCode(request.code);
    if (code === null) {
      throw invalidArgument("That can't be a clipboard code.");
    }
    await this.domain.stream(caller, request.streamId);
    await this.count('lookupsPerIp', caller.ipGroup);
    const record = await this.deps.codes.get(code);
    if (record === undefined) {
      throw unknownCode();
    }
    // Cooling down, or its clipboard closed or moved to a new code.
    if (record.clipboardId === undefined) {
      throw closed();
    }
    const c = await this.deps.clipboards.get(record.clipboardId);
    if (c === undefined || !isOpen(c) || c.record.code !== code) {
      throw closed();
    }
    const live = await this.deps.presence.liveStreams([c.record.ownerStreamId]);
    return lookupView(c, live);
  }

  async requestJoin(
    caller: PublicCaller,
    request: RequestJoinRequest,
  ): Promise<Clipboard> {
    if (
      request.keyCommitment.length !== COMMITMENT_BYTES ||
      request.keyAlgorithm !== Clipboard_KeyAlgorithm.X25519
    ) {
      throw invalidArgument(
        'The key commitment must be 32 bytes, for an X25519 key.',
      );
    }
    const stream = await this.domain.stream(caller, request.streamId);
    await this.count('joinsPerIp', caller.ipGroup);
    const { indexes } = this.deps;
    const plan = (c: StoredClipboard, live: ReadonlySet<string>) =>
      this.planRequest(c, live, caller, stream, request);

    // A repeat writes nothing: the clipboard comes back as it is.
    const done = await this.domain.changeLive(
      request.clipboardId,
      async (c, live) => {
        const found = plan(c, live);
        if (found.kind === 'repeat') {
          return undefined;
        }
        const max = maxExpiryOf(c);
        // A new entry counts toward the tab's clipboard limit (last, as the
        // contract orders it); a clipboard the user is in already, once.
        const freeSlot =
          found.kind === 'new' &&
          (caller.user === undefined || !inAccount(c, caller.user.id))
            ? await this.domain.takeSlot(caller, stream, c.record.id, max)
            : undefined;
        // So the device's tabs that open later find it.
        await indexes.addToDevice(caller.device.id, c.record.id, max);
        return freeSlot;
      },
      (c, now, live) => {
        const found = plan(c, live);
        if (found.kind === 'repeat') {
          return;
        }
        for (const m of found.dead) {
          endEntry(m, now);
        }
        const at = timestampFromMs(now);
        if (found.kind === 'invite') {
          // This tab holds it now; its IP is the one that sent the commitment.
          const m = found.invite;
          moveMember(m, Member_Status.PENDING, now);
          m.streamId = stream.streamId;
          if (stream.info !== undefined) {
            m.info = stream.info;
          }
          m.keyAlgorithm = request.keyAlgorithm;
          m.keyCommitment = new Uint8Array(request.keyCommitment);
          m.publicIp = caller.clientIp;
          // Signed in or not as the committing tab is, not as the device was.
          m.userId = caller.user?.id;
          return;
        }
        c.members.push(
          create(MemberRecordSchema, {
            id: newId(),
            deviceId: caller.device.id,
            ...(stream.info === undefined ? {} : { info: stream.info }),
            keyAlgorithm: request.keyAlgorithm,
            via: found.via,
            status: Member_Status.PENDING,
            publicIp: caller.clientIp,
            createdAt: at,
            clipboardId: c.record.id,
            streamId: stream.streamId,
            ...(caller.user === undefined ? {} : { userId: caller.user.id }),
            updatedAt: at,
            keyCommitment: new Uint8Array(request.keyCommitment),
          }),
        );
        // Not activity: a request alone doesn't move the idle close.
      },
    );
    return this.viewFor(done.clipboard, stream);
  }

  /** RequestJoin's checks 1 to 6, but the clipboard limit; changes nothing. */
  private planRequest(
    c: StoredClipboard,
    live: ReadonlySet<string>,
    caller: PublicCaller,
    stream: PresenceRecord,
    request: RequestJoinRequest,
  ): RequestPlan {
    // 1. Open, and not the owner device.
    assertOpen(c);
    if (c.record.owner?.deviceId === caller.device.id) {
      throw new ConnectError(
        'This is the owner device.',
        Code.PermissionDenied,
      );
    }
    // 2. A repeat from the tab holding this device's entry: a lost response.
    const own = c.members.filter(
      (m) => m.deviceId === caller.device.id && isLive(m),
    );
    const held = own.find((m) => m.streamId === stream.streamId);
    if (held !== undefined) {
      if (bytesEqual(held.keyCommitment, request.keyCommitment)) {
        return { kind: 'repeat' };
      }
      throw notInThisStep();
    }
    // 3. Another tab of the device holds an entry: refused while that tab is
    // open; one that died without leaving ends.
    const dead: MemberRecord[] = [];
    for (const m of own) {
      // An invite nobody holds yet.
      if (m.streamId === '') {
        continue;
      }
      if (live.has(m.streamId)) {
        throw joinedOnAnotherTab();
      }
      dead.push(m);
    }
    // 4. The way in: an open invite, a clipboard on the caller's own account,
    // or else the code, which must be the current one.
    const invite = openInviteOf(c, caller.device.id);
    const account =
      invite === undefined &&
      c.record.onAccount &&
      caller.user !== undefined &&
      c.record.ownerUserId === caller.user.id;
    if (
      invite === undefined &&
      !account &&
      normalizeCode(request.code ?? '') !== c.record.code
    ) {
      throw closed();
    }
    // 5. The owner is active and there's room.
    assertRoomToJoin(c, live, dead);
    if (invite !== undefined) {
      return { kind: 'invite', invite, dead };
    }
    // 6. A new entry takes a waiting place (and the tab's clipboard limit,
    // checked by the caller).
    assertPendingPlace(c, this.deps.config.clipboards.maxPending, dead);
    return {
      kind: 'new',
      via: account ? Member_Via.ACCOUNT : Member_Via.CODE,
      dead,
    };
  }

  async answerJoin(
    caller: PublicCaller,
    request: AnswerJoinRequest,
  ): Promise<Clipboard> {
    if (request.ownerNonce.length !== NONCE_BYTES) {
      throw invalidArgument('The owner nonce must be 32 bytes.');
    }
    const stream = await this.domain.stream(caller, request.streamId);
    const { clipboard } = await this.domain.change(
      request.clipboardId,
      (c, now) => {
        assertOwnerTab(c, stream);
        assertOpen(c);
        const m = memberIn(c, request.memberId);
        if (
          m.status !== Member_Status.PENDING ||
          m.keyCommitment.length === 0
        ) {
          throw notInThisStep();
        }
        // Set once: the same value again is a lost response.
        if (m.ownerNonce.length > 0) {
          if (bytesEqual(m.ownerNonce, request.ownerNonce)) {
            return;
          }
          throw notInThisStep();
        }
        m.ownerNonce = new Uint8Array(request.ownerNonce);
        m.updatedAt = timestampFromMs(now);
      },
    );
    return this.viewFor(clipboard, stream);
  }

  async revealJoin(
    caller: PublicCaller,
    request: RevealJoinRequest,
  ): Promise<Clipboard> {
    if (request.publicKey.length !== KEY_BYTES) {
      throw invalidArgument('The public key must be a 32-byte X25519 key.');
    }
    if ((request.keySignature?.length ?? 0) > SIGNATURE_MAX_SIZE) {
      throw invalidArgument(
        `The key signature can be at most ${SIGNATURE_MAX_SIZE} bytes.`,
      );
    }
    const stream = await this.domain.stream(caller, request.streamId);
    const current = await this.domain.load(request.clipboardId);
    const check = (c: StoredClipboard): MemberRecord => {
      assertOpen(c);
      const m = memberIn(c, request.memberId);
      if (m.streamId !== stream.streamId || m.deviceId !== caller.device.id) {
        throw notASide();
      }
      if (m.status !== Member_Status.PENDING || m.ownerNonce.length === 0) {
        throw notInThisStep();
      }
      return m;
    };
    const commitment = check(current).keyCommitment;
    if (
      !(await commitmentMatches(
        commitment,
        request.clipboardId,
        request.publicKey,
      ))
    ) {
      throw invalidArgument('The key does not match its commitment.');
    }
    const { clipboard } = await this.domain.change(
      request.clipboardId,
      (c, now) => {
        const m = check(c);
        // The commitment is set once; the key checked is the one it binds.
        if (!bytesEqual(m.keyCommitment, commitment)) {
          throw notInThisStep();
        }
        // A repeat with the same key changes nothing.
        if (m.publicKey.length > 0) {
          return;
        }
        m.publicKey = new Uint8Array(request.publicKey);
        if (request.keySignature !== undefined) {
          m.keySignature = new Uint8Array(request.keySignature);
        }
        m.updatedAt = timestampFromMs(now);
      },
    );
    return this.viewFor(clipboard, stream);
  }

  async inviteDevice(
    caller: PublicCaller,
    request: InviteDeviceRequest,
  ): Promise<Clipboard> {
    if (!isId(request.deviceId)) {
      throw invalidArgument('That is not a device ID.');
    }
    const stream = await this.domain.stream(caller, request.streamId);
    const current = await this.domain.load(request.clipboardId);
    assertOwnerTab(current, stream);
    assertOpen(current);
    // Counted once it's known to come from the owner tab, refused or not, on
    // the owner tab's public IP: a device that declined can't be invited
    // again and again.
    await this.count('joinsPerIp', stream.publicIp);
    if (request.deviceId === current.record.owner?.deviceId) {
      throw invalidArgument('The owner device cannot be invited.');
    }
    // Online from the owner tab's public IP, as "On this network" shows it.
    const target = (await this.deps.presence.listDevice(request.deviceId))
      .filter((r) => r.publicIp === stream.publicIp)
      .sort((a, b) => timestampMs(b.createdAt!) - timestampMs(a.createdAt!))[0];
    if (target === undefined) {
      throw notOnNetwork();
    }

    const { config, indexes, invites } = this.deps;
    const open = {
      clipboardId: current.record.id,
      memberId: newId(),
      deviceId: request.deviceId,
    };
    let made = false;
    const { clipboard } = await this.domain.changeLive(
      request.clipboardId,
      async (c) => {
        // So the device's tabs that open later find it.
        await indexes.addToDevice(
          request.deviceId,
          c.record.id,
          maxExpiryOf(c),
        );
        // Indexed before it's written, so no invite escapes the close sweep,
        // which ends it once its device has been offline for PRESENCE_TTL.
        await invites.add(open, Date.now());
        return () => invites.remove(open);
      },
      (c, now, live) => {
        made = false;
        assertOwnerTab(c, stream);
        assertOpen(c);
        // In it already, invited, waiting or joined: nothing changes.
        if (
          c.members.some((m) => m.deviceId === request.deviceId && isLive(m))
        ) {
          return;
        }
        assertRoomToJoin(c, live);
        assertPendingPlace(c, config.clipboards.maxPending);
        const at = timestampFromMs(now);
        made = true;
        c.members.push(
          create(MemberRecordSchema, {
            id: open.memberId,
            deviceId: request.deviceId,
            ...(target.info === undefined ? {} : { info: target.info }),
            via: Member_Via.INVITE,
            status: Member_Status.INVITED,
            publicIp: target.publicIp,
            createdAt: at,
            clipboardId: c.record.id,
            // No tab holds it until one commits.
            streamId: '',
            ...(target.userId === undefined ? {} : { userId: target.userId }),
            updatedAt: at,
          }),
        );
      },
    );
    // Nothing made (the device was in it already): its index entry goes. If
    // that fails, the sweep drops it, as it finds no invite.
    if (!made) {
      await invites.remove(open);
    }
    return this.viewFor(clipboard, stream);
  }

  async acceptJoin(
    caller: PublicCaller,
    request: AcceptJoinRequest,
  ): Promise<Clipboard> {
    const stream = await this.domain.stream(caller, request.streamId);
    const check = (c: StoredClipboard, live: ReadonlySet<string>) => {
      assertOpen(c);
      const m = memberIn(c, request.memberId);
      // The approving side: the tab holding an invite, the owner tab for the rest.
      const invite = m.via === Member_Via.INVITE;
      const approving = invite
        ? m.streamId === stream.streamId && m.deviceId === caller.device.id
        : c.record.ownerStreamId === stream.streamId;
      if (!approving) {
        throw notASide();
      }
      if (m.status !== Member_Status.PENDING || m.publicKey.length === 0) {
        throw notInThisStep();
      }
      assertRoomToJoin(c, live);
      return { m, invite };
    };
    const { clipboard } = await this.domain.changeLive(
      request.clipboardId,
      async (c, live) => {
        const { invite } = check(c, live);
        // An invite counts toward the invited tab's clipboard limit from now.
        if (
          !invite ||
          (caller.user !== undefined && inAccount(c, caller.user.id))
        ) {
          return undefined;
        }
        const max = maxExpiryOf(c);
        return this.domain.takeSlot(caller, stream, c.record.id, max);
      },
      (c, now, live) => {
        const { m } = check(c, live);
        moveMember(m, Member_Status.JOINED, now);
        // A device joining is activity.
        touch(c, now, this.deps.config.clipboards.idleTtl);
      },
    );
    return this.viewFor(clipboard, stream);
  }

  async declineJoin(
    caller: PublicCaller,
    request: DeclineJoinRequest,
  ): Promise<Clipboard> {
    const stream = await this.domain.stream(caller, request.streamId);
    const { clipboard } = await this.domain.change(
      request.clipboardId,
      (c, now) => {
        assertOpen(c);
        const m = memberIn(c, request.memberId);
        const byOwner = c.record.ownerStreamId === stream.streamId;
        // The entry's side: the tab holding it, or any tab of the device while
        // it's only invited.
        const bySide =
          m.deviceId === caller.device.id &&
          (m.streamId === stream.streamId ||
            m.status === Member_Status.INVITED);
        if (!byOwner && !bySide) {
          throw notASide();
        }
        if (
          m.status !== Member_Status.INVITED &&
          m.status !== Member_Status.PENDING
        ) {
          throw notInThisStep();
        }
        const invite = m.via === Member_Via.INVITE;
        const to = byOwner
          ? invite
            ? Member_Status.CANCELLED
            : Member_Status.REJECTED
          : invite
            ? Member_Status.DECLINED
            : Member_Status.CANCELLED;
        moveMember(m, to, now);
      },
    );
    return this.viewFor(clipboard, stream);
  }

  async removeMember(
    caller: PublicCaller,
    request: RemoveMemberRequest,
  ): Promise<Clipboard> {
    const stream = await this.domain.stream(caller, request.streamId);
    const { clipboard } = await this.domain.change(
      request.clipboardId,
      (c, now) => {
        assertOwnerTab(c, stream);
        assertOpen(c);
        const m = memberIn(c, request.memberId);
        if (m.status !== Member_Status.JOINED) {
          throw notInThisStep();
        }
        moveMember(m, Member_Status.REMOVED, now);
        closeIfAbandoned(c, now);
      },
    );
    return this.viewFor(clipboard, stream);
  }
}
