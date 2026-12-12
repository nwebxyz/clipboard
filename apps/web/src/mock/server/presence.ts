import { create } from '@bufbuild/protobuf';
import type { ServiceImpl } from '@connectrpc/connect';
import {
  DeviceInfoSchema,
  type Event,
  EventSchema,
  type NearbyDevice,
  NearbyDeviceSchema,
  PresenceEventSchema,
  type PublicDeviceService,
} from '@clipboard/proto-gen';
import { callerOf } from './callers.js';
import type { OpenStream, ServerState } from './state.js';

/*
 * Presence (docs/devices.md): a device is online while one of its tabs holds
 * an open stream, and on this network for another device when their streams
 * come from the same IP. Also PublicDeviceService.UpdatePresence.
 */

/** The presence snapshot `stream` gets: always the full lists. */
export function presenceFor(state: ServerState, stream: OpenStream): Event {
  const nearby = new Map<string, NearbyDevice>();
  for (const s of state.streams.values()) {
    if (s.ip !== stream.ip || s.deviceId === stream.deviceId) continue;
    // The account's own devices are under "My devices" instead.
    if (stream.user !== null && s.user?.id === stream.user.id) continue;
    nearby.set(
      s.deviceId,
      create(NearbyDeviceSchema, { id: s.deviceId, info: s.info }),
    );
  }
  const value = create(PresenceEventSchema, { nearby: [...nearby.values()] });
  return create(EventSchema, { event: { case: 'presence', value } });
}

/**
 * Sends a fresh snapshot to every stream that may list `changed`'s device:
 * the same network or the same account. Its own device's tabs never list it.
 */
export function publishPresence(state: ServerState, changed: OpenStream): void {
  for (const s of state.streams.values()) {
    if (s.deviceId === changed.deviceId) continue;
    const sameAccount = changed.user !== null && s.user?.id === changed.user.id;
    if (s.ip === changed.ip || sameAccount) {
      s.queue.push(presenceFor(state, s));
    }
  }
}

export function deviceService(
  state: ServerState,
): Partial<ServiceImpl<typeof PublicDeviceService>> {
  return {
    async updatePresence(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const info = req.info ?? create(DeviceInfoSchema);
      let changed: OpenStream | undefined;
      for (const s of state.streams.values()) {
        if (s.deviceId !== caller.deviceId) continue;
        s.info = info;
        changed = s;
      }
      if (changed !== undefined) publishPresence(state, changed);
      return {};
    },
  };
}
