import { create } from '@bufbuild/protobuf';
import {
  type Clipboard,
  Clipboard_CloseReason,
  Clipboard_State,
  Clipboard_Viewer,
  ClipboardSchema,
  type Member,
  Member_Status,
  Member_Via,
  type MemberRecord,
  MemberSchema,
  MemberState,
} from '@clipboard/proto-gen';
import type { StoredClipboard } from '../../stores/clipboards';
import { isLive, shownMembers } from './rules';

/*
 * Each tab's own view of a clipboard, built whenever it's sent
 * (docs/joining.md, "Who sees what"): the owner tab sees every entry with its
 * IP, a member tab only its own device's entries, another tab of a device in
 * it only "Open in another tab", and a signed-in tab an account clipboard it
 * isn't in yet with what it needs to join. Owner and member state come from
 * which streams are live, never from the record.
 */

/** The tab a view is for. */
export interface Tab {
  readonly streamId: string;
  readonly deviceId: string;
  /** The stream's user, when it was opened signed in. */
  readonly userId?: string | undefined;
}

/** What a view is built from, besides the clipboard and the tab. */
export interface ViewContext {
  /** The streams that are open, of those the clipboard names. */
  readonly live: ReadonlySet<string>;
  readonly now: number;
  /** PRESENCE_TTL: how long an ended entry stays shown. */
  readonly presenceTtl: number;
}

/** The streams whose state a clipboard's views show: its owner's and its entries'. */
export function streamsOf(c: StoredClipboard): string[] {
  const ids = new Set([c.record.ownerStreamId]);
  for (const m of c.members) {
    if (m.streamId !== '') {
      ids.add(m.streamId);
    }
  }
  return [...ids];
}

/** Active while its stream is open, gone once it left with members in. */
export function ownerStateOf(
  c: StoredClipboard,
  live: ReadonlySet<string>,
): MemberState {
  if (c.record.ownerLeftAt !== undefined) {
    return MemberState.GONE;
  }
  return live.has(c.record.ownerStreamId)
    ? MemberState.ACTIVE
    : MemberState.INACTIVE;
}

function memberStateOf(
  m: MemberRecord,
  live: ReadonlySet<string>,
): MemberState {
  if (m.status === Member_Status.INVITED) {
    return MemberState.UNKNOWN;
  }
  if (!isLive(m)) {
    return MemberState.GONE;
  }
  return live.has(m.streamId) ? MemberState.ACTIVE : MemberState.INACTIVE;
}

/** Who `tab` is to the clipboard, or undefined when it doesn't see it. */
export function viewerOf(
  c: StoredClipboard,
  tab: Tab,
  now: number,
  presenceTtl: number,
): Clipboard_Viewer | undefined {
  const r = c.record;
  if (r.ownerStreamId === tab.streamId) {
    return Clipboard_Viewer.OWNER;
  }
  const own = shownMembers(c, now, presenceTtl).filter(
    (m) => m.deviceId === tab.deviceId,
  );
  const invited = own.some((m) => m.via === Member_Via.INVITE);
  const onAccount =
    r.onAccount && tab.userId !== undefined && r.ownerUserId === tab.userId;
  // The device's one live entry that a tab holds: its other tabs only see
  // that it's open in another tab, and only when they'd see it at all.
  const held = own.find((m) => isLive(m) && m.streamId !== '');
  if (held !== undefined && held.streamId !== tab.streamId) {
    return invited || onAccount ? Clipboard_Viewer.OTHER_TAB : undefined;
  }
  // An entry nobody holds yet (an invite) reaches every tab of the device.
  if (own.some((m) => m.streamId === tab.streamId || m.streamId === '')) {
    return Clipboard_Viewer.MEMBER;
  }
  const inAnotherTab = r.owner?.deviceId === tab.deviceId || own.some(isLive);
  if (inAnotherTab && (invited || onAccount)) {
    return Clipboard_Viewer.OTHER_TAB;
  }
  if (onAccount) {
    return Clipboard_Viewer.NONE;
  }
  return undefined;
}

function memberOf(
  m: MemberRecord,
  live: ReadonlySet<string>,
  withIp: boolean,
): Member {
  return create(MemberSchema, {
    id: m.id,
    deviceId: m.deviceId,
    ...(m.info === undefined ? {} : { info: m.info }),
    publicKey: m.publicKey,
    keyAlgorithm: m.keyAlgorithm,
    ...(m.keySignature === undefined ? {} : { keySignature: m.keySignature }),
    via: m.via,
    status: m.status,
    state: memberStateOf(m, live),
    ...(withIp ? { publicIp: m.publicIp } : {}),
    ...(m.createdAt === undefined ? {} : { createdAt: m.createdAt }),
    ...(m.joinedAt === undefined ? {} : { joinedAt: m.joinedAt }),
    ...(m.endedAt === undefined ? {} : { endedAt: m.endedAt }),
    keyCommitment: m.keyCommitment,
    ownerNonce: m.ownerNonce,
  });
}

/** The clipboard as `viewer` sees it, `tab` being the viewing tab. */
export function buildView(
  c: StoredClipboard,
  viewer: Clipboard_Viewer,
  tab: Tab,
  context: ViewContext,
): Clipboard {
  const r = c.record;
  const view = create(ClipboardSchema, {
    id: r.id,
    code: r.code,
    ...(r.owner === undefined ? {} : { owner: r.owner }),
    ownerKeyAlgorithm: r.ownerKeyAlgorithm,
    ownerState: ownerStateOf(c, context.live),
    state: r.state,
    closeReason: r.closeReason,
    onAccount: r.onAccount,
    ...(r.maxDevices === undefined ? {} : { maxDevices: r.maxDevices }),
    ...(r.idleExpiresAt === undefined
      ? {}
      : { idleExpiresAt: r.idleExpiresAt }),
    ...(r.maxExpiresAt === undefined ? {} : { maxExpiresAt: r.maxExpiresAt }),
    ...(r.createdAt === undefined ? {} : { createdAt: r.createdAt }),
    viewer,
  });
  // Another tab gets no members, public keys or signatures.
  if (viewer !== Clipboard_Viewer.OTHER_TAB) {
    view.ownerPublicKey = r.ownerPublicKey;
    if (r.ownerKeySignature !== undefined) {
      view.ownerKeySignature = r.ownerKeySignature;
    }
  }
  const shown = shownMembers(c, context.now, context.presenceTtl);
  if (viewer === Clipboard_Viewer.OWNER) {
    view.members = shown.map((m) => memberOf(m, context.live, true));
  } else if (viewer === Clipboard_Viewer.MEMBER) {
    view.members = shown
      .filter((m) => m.deviceId === tab.deviceId)
      .map((m) => memberOf(m, context.live, false));
  }
  return view;
}

/**
 * The answer to LookupClipboard: only what a stranger may see (id, code,
 * owner, owner key, owner state, state and max_devices), viewer NONE.
 */
export function lookupView(
  c: StoredClipboard,
  live: ReadonlySet<string>,
): Clipboard {
  const r = c.record;
  return create(ClipboardSchema, {
    id: r.id,
    code: r.code,
    ...(r.owner === undefined ? {} : { owner: r.owner }),
    ownerPublicKey: r.ownerPublicKey,
    ownerKeyAlgorithm: r.ownerKeyAlgorithm,
    ownerState: ownerStateOf(c, live),
    state: r.state,
    ...(r.maxDevices === undefined ? {} : { maxDevices: r.maxDevices }),
    viewer: Clipboard_Viewer.NONE,
  });
}

/** A clipboard the API no longer knows: only its ID, closed, reason unknown. */
export function closedStub(id: string): Clipboard {
  return create(ClipboardSchema, {
    id,
    state: Clipboard_State.CLOSED,
    closeReason: Clipboard_CloseReason.UNKNOWN,
  });
}
