import { clone, create } from '@bufbuild/protobuf';
import {
  type Clipboard,
  Clipboard_CloseReason,
  Clipboard_State,
  Clipboard_Viewer,
  type ClipboardRecord,
  ClipboardSchema,
  type Member,
  Member_Status,
  Member_Via,
  type MemberRecord,
  MemberSchema,
  MemberState,
} from '@clipboard/proto-gen';
import {
  type ClipboardEntry,
  type OpenStream,
  ownerKeyPatchId,
  type ServerState,
} from './state';

/*
 * Each tab's own view of a clipboard, built when it is sent (docs/joining.md,
 * "Who sees what"): the owner tab sees every entry with its IP, a member tab
 * only its own device's entries, another tab of a device in it nothing but
 * "open in another tab", and a signed-in tab an account clipboard it isn't in
 * yet with what it needs to join.
 */

/** Invited, waiting or joined: still in the clipboard. */
export function isLive(m: MemberRecord): boolean {
  return (
    m.status === Member_Status.INVITED ||
    m.status === Member_Status.PENDING ||
    m.status === Member_Status.JOINED
  );
}

/**
 * Whether an entry counts toward its tab's clipboard limit: joined, or a
 * waiting code or own-device request. An invite counts only once its tab
 * accepts (docs/joining.md, "Keeping anonymous tabs from flooding the API").
 */
export function countsTowardLimit(m: MemberRecord): boolean {
  return (
    m.status === Member_Status.JOINED ||
    (m.status === Member_Status.PENDING && m.via !== Member_Via.INVITE)
  );
}

/** Active while its stream is open, gone once it left with members in. */
export function ownerStateOf(
  state: ServerState,
  entry: ClipboardEntry,
): MemberState {
  if (entry.record.ownerLeftAt !== undefined) {
    return MemberState.GONE;
  }
  return state.streams.has(entry.record.ownerStreamId)
    ? MemberState.ACTIVE
    : MemberState.INACTIVE;
}

function memberStateOf(state: ServerState, m: MemberRecord): MemberState {
  if (m.status === Member_Status.INVITED) {
    return MemberState.UNKNOWN;
  }
  if (!isLive(m)) {
    return MemberState.GONE;
  }
  return state.streams.has(m.streamId)
    ? MemberState.ACTIVE
    : MemberState.INACTIVE;
}

function isOwnersUser(record: ClipboardRecord, stream: OpenStream): boolean {
  return stream.user !== null && record.ownerUserId === stream.user.id;
}

/** Who `stream` is to the clipboard, or undefined when it doesn't see it. */
export function viewerOf(
  entry: ClipboardEntry,
  stream: OpenStream,
): Clipboard_Viewer | undefined {
  const { record, members } = entry;
  if (record.ownerStreamId === stream.id) {
    return Clipboard_Viewer.OWNER;
  }
  const own = members.filter((m) => m.deviceId === stream.deviceId);
  const invited = own.some((m) => m.via === Member_Via.INVITE);
  // The device's one live entry that a tab holds: other tabs only see that
  // it's open in another tab (and only when they'd see the clipboard at all).
  const held = own.find((m) => isLive(m) && m.streamId !== '');
  if (held !== undefined && held.streamId !== stream.id) {
    const sees = invited || (record.onAccount && isOwnersUser(record, stream));
    return sees ? Clipboard_Viewer.OTHER_TAB : undefined;
  }
  // An entry nobody holds yet (an invite) reaches every tab of the device.
  if (own.some((m) => m.streamId === stream.id || m.streamId === '')) {
    return Clipboard_Viewer.MEMBER;
  }
  const onAccount = record.onAccount && isOwnersUser(record, stream);
  const inAnotherTab =
    record.owner?.deviceId === stream.deviceId || own.some(isLive);
  if (inAnotherTab && (invited || onAccount)) {
    return Clipboard_Viewer.OTHER_TAB;
  }
  if (onAccount) {
    return Clipboard_Viewer.NONE;
  }
  return undefined;
}

function memberOf(
  state: ServerState,
  m: MemberRecord,
  withIp: boolean,
): Member {
  return create(MemberSchema, {
    id: m.id,
    deviceId: m.deviceId,
    info: m.info,
    publicKey: m.publicKey,
    keyAlgorithm: m.keyAlgorithm,
    keySignature: m.keySignature,
    via: m.via,
    status: m.status,
    state: memberStateOf(state, m),
    publicIp: withIp ? m.publicIp : undefined,
    createdAt: m.createdAt,
    joinedAt: m.joinedAt,
    endedAt: m.endedAt,
    keyCommitment: m.keyCommitment,
    ownerNonce: m.ownerNonce,
  });
}

/** The owner key `deviceId` is shown: the real one, unless a test patched it. */
function ownerKeyFor(
  state: ServerState,
  entry: ClipboardEntry,
  deviceId: string,
): Uint8Array {
  const { id, ownerPublicKey } = entry.record;
  return (
    state.ownerKeyPatches.get(ownerKeyPatchId(id, deviceId)) ?? ownerPublicKey
  );
}

/** The clipboard as `viewer` sees it. `deviceId` is the viewing device. */
export function buildView(
  state: ServerState,
  entry: ClipboardEntry,
  viewer: Clipboard_Viewer,
  deviceId: string,
): Clipboard {
  const r = entry.record;
  const c = create(ClipboardSchema, {
    id: r.id,
    code: r.code,
    owner: r.owner,
    ownerKeyAlgorithm: r.ownerKeyAlgorithm,
    ownerState: ownerStateOf(state, entry),
    state: r.state,
    closeReason: r.closeReason,
    onAccount: r.onAccount,
    maxDevices: r.maxDevices,
    idleExpiresAt: r.idleExpiresAt,
    maxExpiresAt: r.maxExpiresAt,
    createdAt: r.createdAt,
    viewer,
  });
  // Another tab gets no members, public keys or signatures.
  if (viewer !== Clipboard_Viewer.OTHER_TAB) {
    c.ownerPublicKey = ownerKeyFor(state, entry, deviceId);
    c.ownerKeySignature = r.ownerKeySignature;
  }
  if (viewer === Clipboard_Viewer.OWNER) {
    c.members = entry.members.map((m) => memberOf(state, m, true));
  } else if (viewer === Clipboard_Viewer.MEMBER) {
    c.members = entry.members
      .filter((m) => m.deviceId === deviceId)
      .map((m) => memberOf(state, m, false));
  }
  // A copy that shares nothing with the records.
  return clone(ClipboardSchema, c);
}

/** What `stream` is sent for the clipboard, or undefined when it doesn't see it. */
export function viewFor(
  state: ServerState,
  entry: ClipboardEntry,
  stream: OpenStream,
): Clipboard | undefined {
  const viewer = viewerOf(entry, stream);
  return viewer === undefined
    ? undefined
    : buildView(state, entry, viewer, stream.deviceId);
}

/** The owner tab's view, whether or not its stream is open. */
export function ownerView(
  state: ServerState,
  entry: ClipboardEntry,
): Clipboard {
  return buildView(
    state,
    entry,
    Clipboard_Viewer.OWNER,
    entry.record.owner?.deviceId ?? '',
  );
}

/**
 * The answer to LookupClipboard: only what a stranger may see (id, code,
 * owner, owner key, owner state, state and max_devices), viewer NONE.
 */
export function lookupView(
  state: ServerState,
  entry: ClipboardEntry,
  deviceId: string,
): Clipboard {
  const r = entry.record;
  const c = create(ClipboardSchema, {
    id: r.id,
    code: r.code,
    owner: r.owner,
    ownerPublicKey: ownerKeyFor(state, entry, deviceId),
    ownerKeyAlgorithm: r.ownerKeyAlgorithm,
    ownerState: ownerStateOf(state, entry),
    state: r.state,
    maxDevices: r.maxDevices,
    viewer: Clipboard_Viewer.NONE,
  });
  return clone(ClipboardSchema, c);
}

/** A clipboard the mock doesn't know: only its ID, closed, reason unknown. */
export function closedStub(id: string): Clipboard {
  return create(ClipboardSchema, {
    id,
    state: Clipboard_State.CLOSED,
    closeReason: Clipboard_CloseReason.UNKNOWN,
  });
}
