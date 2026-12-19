import { clone, create } from '@bufbuild/protobuf';
import type { ServiceImpl } from '@connectrpc/connect';
import {
  type Device,
  type DeviceInfo,
  DeviceInfoSchema,
  type DeviceRecord,
  DeviceSchema,
  type Event,
  EventSchema,
  type NearbyDevice,
  NearbyDeviceSchema,
  PresenceEventSchema,
  type PublicDeviceService,
} from '@clipboard/proto-gen';
import { callerOf } from './callers';
import { checkedInfo } from './names';
import { now, type OpenStream, type ServerState } from './state';

/*
 * Presence (docs/devices.md): a device is online while one of its tabs holds
 * an open stream, and on this network for another device when their streams
 * come from the same IP. "My devices" is every registered device of the
 * stream's account, online or not. A registered device's name is the one the
 * API keeps, whatever its stream says. Also PublicDeviceService.UpdatePresence.
 */

const isOnline = (state: ServerState, deviceId: string) =>
  [...state.streams.values()].some((s) => s.deviceId === deviceId);

/** What a device shows: its stream's info, with the registered name if any. */
function infoOf(state: ServerState, s: OpenStream): DeviceInfo {
  const name = state.devices.get(s.deviceId)?.info?.name;
  return name === undefined ? s.info : { ...s.info, name };
}

/** One of the account's devices, as the API returns it. */
export function deviceView(state: ServerState, r: DeviceRecord): Device {
  return create(DeviceSchema, {
    id: r.id,
    info: r.info,
    signingPublicKey: r.signingPublicKey,
    signingAlgorithm: r.signingAlgorithm,
    online: isOnline(state, r.id),
    lastSeenAt: r.lastSeenAt,
    createdAt: r.createdAt,
  });
}

/** Every registered device of `userId`, oldest first. */
export function accountDevices(state: ServerState, userId: string): Device[] {
  return [...state.devices.values()]
    .filter((r) => r.userId === userId)
    .map((r) => deviceView(state, r));
}

/** The presence snapshot `stream` gets: always the full lists. */
export function presenceFor(state: ServerState, stream: OpenStream): Event {
  const nearby = new Map<string, NearbyDevice>();
  for (const s of state.streams.values()) {
    if (s.ip !== stream.ip || s.deviceId === stream.deviceId) {
      continue;
    }
    // The account's own devices are under "My devices" instead.
    if (stream.user !== null && s.user?.id === stream.user.id) {
      continue;
    }
    nearby.set(
      s.deviceId,
      create(NearbyDeviceSchema, { id: s.deviceId, info: infoOf(state, s) }),
    );
  }
  const myDevices =
    stream.user === null ? [] : accountDevices(state, stream.user.id);
  const value = create(PresenceEventSchema, {
    nearby: [...nearby.values()],
    myDevices,
  });
  return create(EventSchema, { event: { case: 'presence', value } });
}

/**
 * Sends a fresh snapshot to every stream that may list `changed`'s device:
 * the same network or the same account. Its own device's tabs never list it
 * under "On this network", but get "My devices" again when it's registered.
 */
export function publishPresence(state: ServerState, changed: OpenStream): void {
  // Its account: the stream's, or the one it's registered to.
  const accountId =
    changed.user?.id ?? state.devices.get(changed.deviceId)?.userId;
  for (const s of state.streams.values()) {
    const sameAccount = accountId !== undefined && s.user?.id === accountId;
    if (s.deviceId === changed.deviceId) {
      if (sameAccount) {
        s.queue.push(presenceFor(state, s));
      }
      continue;
    }
    if (s.ip === changed.ip || sameAccount) {
      s.queue.push(presenceFor(state, s));
    }
  }
}

/** Sends a fresh snapshot to every stream of `userId`: its devices changed. */
export function publishAccount(state: ServerState, userId: string): void {
  for (const s of state.streams.values()) {
    if (s.user?.id === userId) {
      s.queue.push(presenceFor(state, s));
    }
  }
}

/**
 * A device's stream opened or closed: a registered device was seen now, and
 * takes the type, OS and client the stream says (never its name).
 */
export function deviceSeen(
  state: ServerState,
  deviceId: string,
  info?: DeviceInfo,
): void {
  const r = state.devices.get(deviceId);
  if (r === undefined) {
    return;
  }
  r.lastSeenAt = now(state);
  if (info !== undefined) {
    const name = r.info?.name ?? '';
    r.info = clone(DeviceInfoSchema, info);
    r.info.name = name;
  }
}

export function deviceService(
  state: ServerState,
): Partial<ServiceImpl<typeof PublicDeviceService>> {
  return {
    async updatePresence(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const info = checkedInfo(req.info);
      let changed: OpenStream | undefined;
      for (const s of state.streams.values()) {
        if (s.deviceId !== caller.deviceId) {
          continue;
        }
        s.info = info;
        changed = s;
      }
      if (changed !== undefined) {
        publishPresence(state, changed);
      }
      return {};
    },
  };
}
