import {
  create,
  type DescMessage,
  type MessageInitShape,
  type MessageShape,
} from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { CLIPBOARD_IDLE_TTL, CLIPBOARD_MAX_LIFETIME } from '@clipboard/config';
import {
  Clipboard_State,
  Clipboard_Viewer,
  ClipboardSchema,
  type Device,
  DeviceInfo_Client,
  DeviceInfo_Os,
  DeviceInfo_Type,
  DeviceSchema,
  Item_Kind,
  Item_State,
  ItemHeaderSchema,
  ItemSchema,
  Member_Status,
  Member_Via,
  MemberSchema,
  MemberState,
  type NearbyDevice,
  NearbyDeviceSchema,
} from '@clipboard/proto-gen';
import type {
  ClipboardState,
  ItemState,
  JoinProgress,
  JoinView,
  MemberView,
} from '../../client/types';
import { emptyState, SELF_DEVICE_ID } from './fakeEngine';

/*
 * Engine state for UI tests, with the mockup's sample devices and items.
 * Each builder takes overrides: plain fields replace the builder's, and the
 * proto messages inside (`clipboard`, `member`, `item`, `header`) take the
 * fields of a `create()` init, merged over the builder's. Times start at
 * `Date.now()` when the builder runs (the faked time, under fake timers),
 * with the default idle TTL and lifetime from @clipboard/config.
 */

/** The fields of a `create()` init, not a built message, so inits merge. */
type Init<Desc extends DescMessage> = Exclude<
  MessageInitShape<Desc>,
  MessageShape<Desc>
>;
type ClipboardInit = Init<typeof ClipboardSchema>;
type MemberInit = Init<typeof MemberSchema>;
type ItemInit = Init<typeof ItemSchema>;
type ItemHeaderInit = Init<typeof ItemHeaderSchema>;
type NearbyDeviceInit = Init<typeof NearbyDeviceSchema>;
type DeviceInit = Init<typeof DeviceSchema>;

export interface ClipboardOverrides extends Partial<
  Omit<ClipboardState, 'clipboard'>
> {
  /**
   * Fields of the clipboard snapshot. Its `members` follow the state's
   * `members` when only those are given, and the other way round.
   */
  clipboard?: ClipboardInit;
}

export interface MemberViewOverrides extends Partial<
  Omit<MemberView, 'member'>
> {
  member?: MemberInit;
}

export interface ItemStateOverrides extends Partial<
  Omit<ItemState, 'item' | 'header'>
> {
  item?: ItemInit;
  /** Fields of the decrypted header; `null` for an item with none yet. */
  header?: ItemHeaderInit | null;
}

/** The mockup's owner clipboard: Clipboard 7Q4-KX9, started here. */
export const OWNER_CLIPBOARD_ID = 'clipboard-7q4kx9';
/** The mockup's member clipboard: from Papaya, R8F-2ZD. */
export const MEMBER_CLIPBOARD_ID = 'clipboard-r8f2zd';

function times(nowMs = Date.now()) {
  return {
    createdAt: timestampFromMs(nowMs),
    idleExpiresAt: timestampFromMs(nowMs + CLIPBOARD_IDLE_TTL),
    maxExpiresAt: timestampFromMs(nowMs + CLIPBOARD_MAX_LIFETIME),
  };
}

function clipboardState(
  base: ClipboardInit,
  defaults: Omit<ClipboardState, 'clipboard' | 'members'>,
  o: ClipboardOverrides,
): ClipboardState {
  const init: ClipboardInit = { ...base, ...o.clipboard };
  // The snapshot's members follow the views when only those are given.
  if (o.members !== undefined && o.clipboard?.members === undefined) {
    init.members = o.members.map((v) => v.member);
  }
  const clipboard = create(ClipboardSchema, init);
  return {
    ...defaults,
    ...o,
    clipboard,
    members:
      o.members ??
      clipboard.members.map((member) => ({
        member,
        awaitingLetIn: false,
        newDevice: false,
      })),
  };
}

/** A clipboard this tab owns, open, with nobody in it yet. */
export function ownerClipboard(o: ClipboardOverrides = {}): ClipboardState {
  const self = emptyState().self;
  return clipboardState(
    {
      id: OWNER_CLIPBOARD_ID,
      code: '7Q4KX9',
      owner: { deviceId: SELF_DEVICE_ID, info: self.info },
      ownerState: MemberState.ACTIVE,
      state: Clipboard_State.OPEN,
      viewer: Clipboard_Viewer.OWNER,
      ...times(),
    },
    {
      role: 'owner',
      items: [],
      log: [],
      idleTtlMs: CLIPBOARD_IDLE_TTL,
      localOnly: false,
    },
    o,
  );
}

/**
 * A clipboard this tab joined with Papaya's code: open, with the owner
 * there, and this device's entry joined.
 */
export function memberClipboard(o: ClipboardOverrides = {}): ClipboardState {
  const self = emptyState().self;
  return clipboardState(
    {
      id: MEMBER_CLIPBOARD_ID,
      code: 'R8F2ZD',
      owner: {
        deviceId: 'device-papaya',
        info: {
          name: 'Papaya',
          type: DeviceInfo_Type.MOBILE,
          os: DeviceInfo_Os.IOS,
          client: DeviceInfo_Client.SAFARI,
        },
      },
      ownerState: MemberState.ACTIVE,
      state: Clipboard_State.OPEN,
      viewer: Clipboard_Viewer.MEMBER,
      members: [
        {
          id: 'member-mango',
          deviceId: SELF_DEVICE_ID,
          info: self.info,
          via: Member_Via.CODE,
          status: Member_Status.JOINED,
          state: MemberState.ACTIVE,
        },
      ],
      ...times(),
    },
    {
      role: 'member',
      items: [],
      log: [],
      localOnly: false,
      join: { phase: 'joined', how: 'code' },
    },
    o,
  );
}

/** As the owner sees a member: Kiwi, joined with the code. */
export function memberView(o: MemberViewOverrides = {}): MemberView {
  const { member, ...rest } = o;
  return {
    awaitingLetIn: false,
    newDevice: false,
    ...rest,
    member: create(MemberSchema, {
      id: 'member-kiwi',
      deviceId: 'device-kiwi',
      info: {
        name: 'Kiwi',
        type: DeviceInfo_Type.DESKTOP,
        os: DeviceInfo_Os.WINDOWS,
        client: DeviceInfo_Client.CHROME,
      },
      via: Member_Via.CODE,
      status: Member_Status.JOINED,
      state: MemberState.ACTIVE,
      createdAt: timestampFromMs(Date.now()),
      ...member,
    }),
  };
}

/** An item from someone else, uploaded and readable: quarterly-report.pdf. */
export function itemState(o: ItemStateOverrides = {}): ItemState {
  const { item, header, ...rest } = o;
  const size = 2_100_000n;
  const state: ItemState = {
    mine: false,
    readable: true,
    ...rest,
    item: create(ItemSchema, {
      id: 'item-report',
      clipboardId: OWNER_CLIPBOARD_ID,
      kind: Item_Kind.FILE,
      size,
      uploadedSize: size,
      state: Item_State.READY,
      createdAt: timestampFromMs(Date.now()),
      ...item,
    }),
  };
  if (header === null) {
    return state;
  }
  return {
    ...state,
    header: create(ItemHeaderSchema, {
      fileName: 'quarterly-report.pdf',
      mimeType: 'application/pdf',
      contentSize: size,
      ...header,
    }),
  };
}

/** This tab's code join, its key revealed, waiting for the owner: code K7Q2. */
export function joinView(o: Partial<JoinView> = {}): JoinView {
  return { phase: 'revealed', checkCode: 'K7Q2', how: 'code', ...o };
}

/**
 * This device's own entry, as a member's view shows it: Mango, joined with
 * the code. `member` fields replace those.
 */
export function selfMember(member: MemberInit = {}): MemberView {
  return memberView({
    member: {
      id: 'member-mango',
      deviceId: SELF_DEVICE_ID,
      info: emptyState().self.info,
      ...member,
    },
  });
}

/** The mockup's account clipboard: from Work MacBook, M2P-8RT. */
export const ACCOUNT_CLIPBOARD_ID = 'clipboard-m2p8rt';

export interface AccountClipboardOverrides extends Omit<
  ClipboardOverrides,
  'join'
> {
  /** This tab's join: an own-device join unless it says how. */
  join?: JoinProgress & Partial<Pick<JoinView, 'how'>>;
}

/**
 * A clipboard another device of the account started, that this tab sees but
 * isn't in yet (viewer NONE): open, its owner active, no join running. A
 * join given is an own-device join unless it says how.
 */
export function accountClipboard({
  join,
  ...rest
}: AccountClipboardOverrides = {}): ClipboardState {
  const o: ClipboardOverrides =
    join === undefined ? rest : { ...rest, join: { how: 'account', ...join } };
  return clipboardState(
    {
      id: ACCOUNT_CLIPBOARD_ID,
      code: 'M2P8RT',
      owner: {
        deviceId: 'device-work',
        info: {
          name: 'Work MacBook',
          type: DeviceInfo_Type.DESKTOP,
          os: DeviceInfo_Os.MACOS,
          client: DeviceInfo_Client.SAFARI,
        },
      },
      ownerState: MemberState.ACTIVE,
      state: Clipboard_State.OPEN,
      viewer: Clipboard_Viewer.NONE,
      onAccount: true,
      ...times(),
    },
    { role: 'none', items: [], log: [], localOnly: false },
    o,
  );
}

/** A device on this network, as the stream lists it: Kiwi, Windows · Edge. */
export function nearbyDevice(o: NearbyDeviceInit = {}): NearbyDevice {
  return create(NearbyDeviceSchema, {
    id: 'device-kiwi',
    info: {
      name: 'Kiwi',
      type: DeviceInfo_Type.DESKTOP,
      os: DeviceInfo_Os.WINDOWS,
      client: DeviceInfo_Client.EDGE,
    },
    ...o,
  });
}

/**
 * One of the account's devices, as "My devices" lists it: Sam's iPhone,
 * iOS · app, online.
 */
export function accountDevice(o: DeviceInit = {}): Device {
  return create(DeviceSchema, {
    id: 'device-iphone',
    info: {
      name: "Sam's iPhone",
      type: DeviceInfo_Type.MOBILE,
      os: DeviceInfo_Os.IOS,
      client: DeviceInfo_Client.APP,
    },
    online: true,
    ...o,
  });
}
