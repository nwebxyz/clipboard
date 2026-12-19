import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import { randomBytes, verifyOwnerKey } from '@clipboard/crypto';
import { type Event, MemberState } from '@clipboard/proto-gen';
import { formatCode } from '@clipboard/protocol';
import { describe, expect, test, vi } from 'vitest';
import {
  ownDevices,
  prepareDevice,
  startDevice,
  trustEachOther,
} from '../mock/testing/devices';
import { createTestWorld } from '../mock/testing/world';
import { JoinError } from './joining/outcomes';
import { clipboardOf } from './testing/engine';
import {
  CHECK_CODE,
  codesShown,
  deviceIdOf,
  joinAndReveal,
  rowOf,
} from './testing/joining';
import type { Engine } from './types';

/*
 * What each tab checks itself for own devices (docs/joining.md): the key a
 * signature is checked against comes from the tab's trusted list, never from
 * the API; the signing keys a code was made with are kept.
 */

const SECOND = 1000;
const MINUTE = 60 * SECOND;

const listed = (e: Engine, deviceId: string) =>
  e.getState().myDevices.find((d) => d.id === deviceId);

/** Flips a byte of the signature a device sends with its key. */
const badSignature: Interceptor = (next) => (req) => {
  if (req.method.name === 'RevealJoin') {
    const m = req.message as { keySignature?: Uint8Array };
    if (m.keySignature) {
      m.keySignature = new Uint8Array(m.keySignature);
      m.keySignature[0] = (m.keySignature[0] ?? 0) ^ 1;
    }
  }
  return next(req);
};

describe('signatures are checked against the trusted list', () => {
  test('a trusted device whose signature does not check out is not accepted by itself', async () => {
    const world = createTestWorld();
    const mango = await prepareDevice('Mango');
    const macbook = await prepareDevice('Work MacBook');
    await trustEachOther(mango, macbook);
    const owner = await startDevice(world, mango);
    const device = await startDevice(world, macbook, {
      intercept: badSignature,
    });
    const id = await owner.startClipboard([]);

    await vi.waitFor(() => {
      const row = rowOf(owner, id, device);
      expect(row.warning).toBe('key-changed');
      expect(row.newDevice).toBe(true);
    });
    await world.clock.advance(SECOND);
    expect(world.server.debug.calls('AcceptJoin')).toBe(0);
  });

  test('an owner key the server swapped fails the owner signature: a warning, and no join', async () => {
    const world = createTestWorld();
    const mango = await prepareDevice('Mango');
    const macbook = await prepareDevice('Work MacBook');
    await trustEachOther(mango, macbook);
    const owner = await startDevice(world, mango);
    // Every snapshot the device gets of Mango's clipboards has another key.
    const fake = randomBytes(32);
    async function* swap(events: AsyncIterable<Event>) {
      for await (const e of events) {
        const c = e.event.case === 'clipboard' ? e.event.value : undefined;
        if (c?.owner?.deviceId === mango.deviceId) {
          c.ownerPublicKey = fake;
        }
        yield e;
      }
    }
    const device = await startDevice(world, macbook, {
      intercept: (next) => async (req) => {
        const res = await next(req);
        if (!res.stream) {
          return res;
        }
        return { ...res, message: swap(res.message as AsyncIterable<Event>) };
      },
    });
    const id = await owner.startClipboard([]);

    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join?.warning).toBe('key-changed'),
    );
    await world.clock.advance(MINUTE);
    expect(world.server.debug.calls('RequestJoin')).toBe(0);
  });

  test('the owner warns when the account lists another key for a device it trusts', async () => {
    const world = createTestWorld();
    const { macbook, owner, device } = await ownDevices(world, {
      trusted: true,
    });
    world.server.debug.patchDevice(macbook.deviceId, {
      signingPublicKey: randomBytes(32),
    });
    await vi.waitFor(() =>
      expect(listed(owner, macbook.deviceId)?.signingPublicKey).not.toEqual(
        macbook.signingPublicKey,
      ),
    );
    const id = await owner.startClipboard([]);

    await vi.waitFor(() => {
      const row = rowOf(owner, id, device);
      expect(row.warning).toBe('key-changed');
      expect(row.checkCode).toMatch(CHECK_CODE);
      expect(clipboardOf(device, id).join?.checkCode).toMatch(CHECK_CODE);
    });
    // Made with the key the server listed: the screens differ.
    expect(rowOf(owner, id, device).checkCode).not.toBe(
      clipboardOf(device, id).join?.checkCode,
    );
    await world.clock.advance(SECOND);
    expect(world.server.debug.calls('AcceptJoin')).toBe(0);
  });

  test('a signed-in owner signs its clipboard key; an anonymous one does not', async () => {
    const world = createTestWorld();
    const mango = await prepareDevice('Mango');
    const owner = await startDevice(world, mango);
    const id = await owner.startClipboard([]);
    const c = clipboardOf(owner, id).clipboard;
    expect(
      await verifyOwnerKey(
        mango.signingPublicKey,
        c.ownerKeySignature ?? new Uint8Array(),
        mango.deviceId,
        c.ownerPublicKey,
      ),
    ).toBe(true);

    const kiwi = await world.device({ name: 'Kiwi', ip: '198.51.100.9' });
    const anon = await kiwi.startClipboard([]);
    expect(clipboardOf(kiwi, anon).clipboard.ownerKeySignature).toBeUndefined();
  });
});

describe('the signing keys a code was made with', () => {
  test('are kept, and are the keys each side trusts', async () => {
    const world = createTestWorld();
    const { mango, macbook, owner, device } = await ownDevices(world);
    const id = await owner.startClipboard([]);
    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join?.checkCode).toMatch(CHECK_CODE),
    );
    await vi.waitFor(() =>
      expect(rowOf(owner, id, device).checkCode).toBe(
        clipboardOf(device, id).join?.checkCode,
      ),
    );
    const code = rowOf(owner, id, device).checkCode;

    // Later device lists say otherwise: nothing changes.
    world.server.debug.patchDevice(mango.deviceId, {
      signingPublicKey: randomBytes(32),
    });
    world.server.debug.patchDevice(macbook.deviceId, {
      signingPublicKey: randomBytes(32),
    });
    await vi.waitFor(() =>
      expect(listed(device, mango.deviceId)?.signingPublicKey).not.toEqual(
        mango.signingPublicKey,
      ),
    );
    await owner.extend(id);
    await world.clock.advance(SECOND);
    expect(rowOf(owner, id, device).checkCode).toBe(code);
    expect(clipboardOf(device, id).join?.checkCode).toBe(code);

    // Trusted with the key the code was made with, not the one listed now.
    await owner.trustAndAccept(id, rowOf(owner, id, device).member.id);
    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join?.phase).toBe('joined'),
    );
    expect((await mango.stored()).trusted).toEqual([macbook.trusted]);
  });
});

describe('several own-device joins at once', () => {
  test('a device joins every clipboard of the account by itself, however many wait', async () => {
    const world = createTestWorld();
    const { owner, device } = await ownDevices(world);
    // A third device of the account; nobody trusts anybody.
    const desk = await startDevice(world, await prepareDevice('Desk'));
    const first = await owner.startClipboard([]);
    const second = await desk.startClipboard([]);

    // Both wait for Trust & accept, each with its code.
    for (const [by, id] of [
      [owner, first],
      [desk, second],
    ] as const) {
      const { row, shown } = await codesShown(by, device, id);
      expect(row.checkCode).toBe(shown);
      expect(clipboardOf(device, id).join?.phase).toBe('revealed');
    }
  });
});

describe('an owner device that is inactive', () => {
  test('the device waits, then joins once the owner is back', async () => {
    const world = createTestWorld();
    const net = { offline: false };
    const intercept: Interceptor = (next) => (req) => {
      if (net.offline && req.method.name === 'Subscribe') {
        return Promise.reject(new ConnectError('Offline.', Code.Unavailable));
      }
      return next(req);
    };
    const mango = await prepareDevice('Mango');
    const macbook = await prepareDevice('Work MacBook');
    await trustEachOther(mango, macbook);
    const owner = await startDevice(world, mango, { intercept });
    const id = await owner.startClipboard([]);
    net.offline = true;
    const [s] = world.server.debug.streams(deviceIdOf(owner));
    world.server.debug.dropStream(s?.id ?? '');
    const device = await startDevice(world, macbook);

    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join?.error).toBe('owner-inactive'),
    );
    expect(world.server.debug.calls('RequestJoin')).toBe(0);

    net.offline = false;
    await vi.waitFor(async () => {
      await world.clock.advance(SECOND);
      expect(clipboardOf(device, id).clipboard.ownerState).toBe(
        MemberState.ACTIVE,
      );
    });
    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join?.phase).toBe('joined'),
    );
  });
});

describe('an owner device not listed yet', () => {
  test('typing the code says so, and sends nothing', async () => {
    const world = createTestWorld();
    const mango = await prepareDevice('Mango');
    const macbook = await prepareDevice('Work MacBook');
    const owner = await startDevice(world, mango);
    // Work MacBook's tab never sees an account list with Mango on it.
    async function* unlisted(events: AsyncIterable<Event>) {
      for await (const e of events) {
        const lists =
          e.event.case === 'presence' &&
          e.event.value.myDevices.some((d) => d.id === mango.deviceId);
        if (!lists) {
          yield e;
        }
      }
    }
    const device = await startDevice(world, macbook, {
      intercept: (next) => async (req) => {
        const res = await next(req);
        if (!res.stream) {
          return res;
        }
        const events = res.message as AsyncIterable<Event>;
        return { ...res, message: unlisted(events) };
      },
    });
    const id = await owner.startClipboard([]);
    await vi.waitFor(() => expect(clipboardOf(device, id).role).toBe('none'));

    const code = formatCode(clipboardOf(owner, id).clipboard.code);
    const joined = device.joinByCode(code);
    await expect(joined).rejects.toBeInstanceOf(JoinError);
    await expect(joined).rejects.toMatchObject({
      reason: 'owner-not-listed',
      message:
        "The owner device isn't in My devices yet. Try again in a moment.",
    });
    expect(world.server.debug.calls('RequestJoin')).toBe(0);
    expect(listed(device, mango.deviceId)).toBeUndefined();
  });
});

describe('device actions', () => {
  test('renaming another device of the account', async () => {
    const world = createTestWorld();
    const { macbook, owner, device } = await ownDevices(world);
    await owner.renameDevice(macbook.deviceId, 'Laptop');
    await vi.waitFor(() =>
      expect(listed(device, macbook.deviceId)?.info?.name).toBe('Laptop'),
    );
  });

  test('trust actions refuse what is not waiting for them', async () => {
    const world = createTestWorld();
    const { owner, device } = await ownDevices(world, { trusted: true });
    const id = await owner.startClipboard([]);
    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join?.phase).toBe('joined'),
    );
    const row = rowOf(owner, id, device);
    await expect(owner.trustAndAccept(id, row.member.id)).rejects.toMatchObject(
      { reason: 'not-waiting' },
    );

    // A code join is never trusted.
    const kiwi = await world.device({ name: 'Kiwi' });
    await joinAndReveal(kiwi, id, clipboardOf(owner, id).clipboard.code);
    const asked = rowOf(owner, id, kiwi);
    await expect(
      owner.trustAndAccept(id, asked.member.id),
    ).rejects.toMatchObject({ reason: 'not-new-device' });
    expect(world.server.debug.calls('AcceptJoin')).toBe(1);
  });
});
