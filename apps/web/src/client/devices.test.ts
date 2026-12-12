import { checkCode, randomBytes } from '@clipboard/crypto';
import { Member_Status, Member_Via, MemberState } from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import {
  ownDevices,
  prepareDevice,
  startDevice,
} from '../mock/testing/devices.js';
import {
  createTestWorld,
  MOCK_LOGIN_DELAY_MS,
  SAM,
} from '../mock/testing/world.js';
import { PRESENCE_TTL_MS } from './stream.js';
import { clipboardOf } from './testing/engine.js';
import { itemOf, itemsOf, until } from './testing/items.js';
import { CHECK_CODE, deviceIdOf, rowOf } from './testing/joining.js';
import type { Engine } from './types.js';

/*
 * Own devices (docs/joining.md, "My devices"; docs/transfer-protocol.md, "My
 * devices"), login and logout (docs/devices.md): two of Sam's devices, Mango
 * owning and Work MacBook joining.
 */

const MINUTE = 60_000;

const listed = (e: Engine, deviceId: string) =>
  e.getState().myDevices.find((d) => d.id === deviceId);

/** Waits for both sides of an untrusted own-device join to show their codes. */
async function codesShown(owner: Engine, device: Engine, id: string) {
  await vi.waitFor(() => {
    expect(rowOf(owner, id, device).checkCode).toMatch(CHECK_CODE);
    expect(clipboardOf(device, id).join?.checkCode).toMatch(CHECK_CODE);
  });
  return {
    row: rowOf(owner, id, device),
    shown: clipboardOf(device, id).join?.checkCode,
  };
}

describe('own devices', () => {
  test('trusted both ways: joins with no click and no check code', async () => {
    const world = createTestWorld();
    const { owner, device } = await ownDevices(world, { trusted: true });
    const id = await owner.startClipboard([{ kind: 'text', text: 'hello' }]);

    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join?.phase).toBe('joined'),
    );
    expect(clipboardOf(device, id).role).toBe('member');
    expect(clipboardOf(device, id).join?.checkCode).toBeUndefined();
    expect(clipboardOf(device, id).join?.trustOwnerPrompt).toBeUndefined();
    await vi.waitFor(() =>
      expect(rowOf(owner, id, device).member.status).toBe(Member_Status.JOINED),
    );
    const row = rowOf(owner, id, device);
    expect(row.member.via).toBe(Member_Via.ACCOUNT);
    expect(row).toMatchObject({ newDevice: false, needsClick: false });
    expect(row.checkCode).toBeUndefined();
    expect(row.warning).toBeUndefined();
    expect(world.server.debug.calls('AcceptJoin')).toBe(1);
    // Approved by its signature: the owner's items' keys go to it.
    const [item] = itemsOf(owner, id);
    await until(world.clock, () =>
      expect(itemOf(device, id, item?.item.id ?? '')).toMatchObject({
        readable: true,
        header: { textPreview: 'hello' },
      }),
    );
  });

  test('not trusted: both show the same code, made with both signing keys', async () => {
    const world = createTestWorld();
    const { mango, macbook, owner, device } = await ownDevices(world);
    const id = await owner.startClipboard([]);

    const { row, shown } = await codesShown(owner, device, id);
    expect(row.newDevice).toBe(true);
    expect(row.checkCode).toBe(shown);
    const values = {
      clipboardId: id,
      ownerPublicKey: clipboardOf(owner, id).clipboard.ownerPublicKey,
      memberPublicKey: row.member.publicKey,
      ownerNonce: row.member.ownerNonce,
    };
    const signingKeys = {
      owner: mango.signingPublicKey,
      member: macbook.signingPublicKey,
    };
    expect(await checkCode({ ...values, signingKeys })).toBe(shown);
    expect(await checkCode(values)).not.toBe(shown);
    expect(clipboardOf(device, id).join?.trustOwnerPrompt).toEqual({
      deviceId: mango.deviceId,
      name: 'Mango',
    });
    expect(world.server.debug.calls('AcceptJoin')).toBe(0);
  });

  test('trusting: each side trusts the other on its own click, then the next one joins by itself', async () => {
    const world = createTestWorld();
    const { mango, macbook, owner, device } = await ownDevices(world);
    const id = await owner.startClipboard([]);
    const { row } = await codesShown(owner, device, id);

    await owner.trustAndAccept(id, row.member.id);
    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join?.phase).toBe('joined'),
    );
    expect((await mango.stored()).trusted).toEqual([macbook.trusted]);
    // Being accepted isn't enough: the device trusts the owner on its click.
    expect((await macbook.stored()).trusted).toEqual([]);
    expect(clipboardOf(device, id).join?.trustOwnerPrompt?.deviceId).toBe(
      mango.deviceId,
    );

    await device.trustOwner(id);
    expect(clipboardOf(device, id).join?.trustOwnerPrompt).toBeUndefined();
    expect((await macbook.stored()).trusted).toEqual([mango.trusted]);

    const next = await owner.startClipboard([]);
    await vi.waitFor(() =>
      expect(clipboardOf(device, next).join?.phase).toBe('joined'),
    );
    expect(clipboardOf(device, next).join?.checkCode).toBeUndefined();
    expect(rowOf(owner, next, device).newDevice).toBe(false);
    expect(world.server.debug.calls('AcceptJoin')).toBe(2);
  });

  test('a signing key the server swapped: two codes while untrusted', async () => {
    const world = createTestWorld();
    const { mango, owner, device } = await ownDevices(world);
    const fake = randomBytes(32);
    world.server.debug.patchDevice(mango.deviceId, { signingPublicKey: fake });
    await vi.waitFor(() =>
      expect(listed(device, mango.deviceId)?.signingPublicKey).toEqual(fake),
    );
    const id = await owner.startClipboard([]);

    const { row, shown } = await codesShown(owner, device, id);
    expect(row.checkCode).not.toBe(shown);
  });

  test('a signing key the server swapped: a warning while trusted, and no join', async () => {
    const world = createTestWorld();
    const { mango, owner, device } = await ownDevices(world, { trusted: true });
    const fake = randomBytes(32);
    world.server.debug.patchDevice(mango.deviceId, { signingPublicKey: fake });
    await vi.waitFor(() =>
      expect(listed(device, mango.deviceId)?.signingPublicKey).toEqual(fake),
    );
    const id = await owner.startClipboard([]);

    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join?.warning).toBe('key-changed'),
    );
    await world.clock.advance(MINUTE);
    expect(world.server.debug.calls('RequestJoin')).toBe(0);
    expect(clipboardOf(device, id).role).toBe('none');
  });

  test('a rejected own device does not ask again for that clipboard', async () => {
    const world = createTestWorld();
    const { owner, device } = await ownDevices(world);
    const id = await owner.startClipboard([]);
    const { row } = await codesShown(owner, device, id);

    await owner.reject(id, row.member.id);
    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join?.error).toBe('rejected'),
    );
    // The ended entry goes after PRESENCE_TTL; the clipboard is still there.
    await world.clock.advance(PRESENCE_TTL_MS + MINUTE);
    await vi.waitFor(() =>
      expect(clipboardOf(owner, id).clipboard.members).toEqual([]),
    );
    expect(world.server.debug.calls('RequestJoin')).toBe(1);
  });
});

describe('logging in and out', () => {
  test('login registers the device and keeps its clipboard, on this device only', async () => {
    const world = createTestWorld();
    const mango = await world.device({ name: 'Mango', user: null });
    const deviceId = deviceIdOf(mango);
    const id = await mango.startClipboard([]);
    const [before] = world.server.debug.streams(deviceId);

    const loggedIn = mango.login();
    await world.clock.advance(MOCK_LOGIN_DELAY_MS);
    await loggedIn;
    expect(world.server.debug.calls('CreateDevice')).toBe(1);
    expect(mango.getState().user).toEqual(SAM);
    await vi.waitFor(() => {
      expect(mango.getState().connection).toBe('open');
      const [after] = world.server.debug.streams(deviceId);
      expect(after?.previousStreamId).toBe(before?.id);
      expect(after?.clipboardIds).toEqual([id]);
    });
    await vi.waitFor(() =>
      expect(clipboardOf(mango, id)).toMatchObject({
        role: 'owner',
        localOnly: true,
      }),
    );
    expect(mango.getState().limits?.maxClipboards).toBe(10);
    await vi.waitFor(() => expect(listed(mango, deviceId)).toBeDefined());
  });

  test('logout leaves every clipboard and makes a new device with no trusted list', async () => {
    const world = createTestWorld();
    const { mango, macbook, owner, device } = await ownDevices(world, {
      trusted: true,
    });
    const joined = await owner.startClipboard([]);
    await vi.waitFor(() =>
      expect(clipboardOf(device, joined).join?.phase).toBe('joined'),
    );
    // Its own clipboard, which the owner device joins by itself.
    const own = await device.startClipboard([]);
    await vi.waitFor(() =>
      expect(clipboardOf(owner, own).join?.phase).toBe('joined'),
    );

    await device.logout();
    expect(world.server.debug.calls('LeaveClipboards')).toBe(1);
    expect(world.server.debug.calls('DeleteDevice')).toBe(1);
    expect(device.getState().user).toBeNull();
    expect(device.getState().clipboards).toEqual([]);
    expect(deviceIdOf(device)).not.toBe(macbook.deviceId);
    expect((await macbook.stored()).trusted).toEqual([]);
    await vi.waitFor(() => {
      const row = clipboardOf(owner, joined).members[0];
      expect(row?.member.deviceId).toBe(macbook.deviceId);
      expect(row?.member.status).toBe(Member_Status.LEFT);
      expect(clipboardOf(owner, own).clipboard.ownerState).toBe(
        MemberState.GONE,
      );
    });
    await vi.waitFor(() =>
      expect(listed(owner, macbook.deviceId)).toBeUndefined(),
    );
    // Gone from the account's list: the owner device trusts it no more.
    await vi.waitFor(async () =>
      expect((await mango.stored()).trusted).toEqual([]),
    );
  });

  test('a device the API knows with another signing key becomes a new device', async () => {
    const world = createTestWorld();
    const mango = await prepareDevice('Mango');
    const first = await startDevice(world, mango);
    await vi.waitFor(() => expect(listed(first, mango.deviceId)).toBeDefined());
    first.stop();
    world.server.debug.patchDevice(mango.deviceId, {
      signingPublicKey: randomBytes(32),
    });

    const again = await startDevice(world, mango);
    // Refused (SIGNING_KEY_CHANGED), then registered as a new device.
    expect(world.server.debug.calls('CreateDevice')).toBe(3);
    expect(deviceIdOf(again)).not.toBe(mango.deviceId);
    const stored = await mango.stored();
    expect(stored.signing.publicKey).not.toEqual(mango.signingPublicKey);
    expect(stored.name).toBe('Mango');
    await vi.waitFor(() =>
      expect(listed(again, deviceIdOf(again))).toBeDefined(),
    );
  });

  test('removeDevice drops it from My devices and from the trusted list', async () => {
    const world = createTestWorld();
    const { mango, macbook, owner } = await ownDevices(world, {
      trusted: true,
    });
    await vi.waitFor(() =>
      expect(listed(owner, macbook.deviceId)).toBeDefined(),
    );

    await owner.removeDevice(macbook.deviceId);
    await vi.waitFor(() =>
      expect(listed(owner, macbook.deviceId)).toBeUndefined(),
    );
    expect((await mango.stored()).trusted).toEqual([]);
  });

  test('renameDevice of this device: the new name here and in My devices elsewhere', async () => {
    const world = createTestWorld();
    const mango = await prepareDevice('Mango');
    const macbook = await prepareDevice('Work MacBook');
    const owner = await startDevice(world, mango);
    const device = await startDevice(world, macbook);

    await owner.renameDevice(mango.deviceId, 'Desk');
    expect(owner.getState().self.name).toBe('Desk');
    expect((await mango.stored()).name).toBe('Desk');
    await vi.waitFor(() =>
      expect(listed(device, mango.deviceId)?.info?.name).toBe('Desk'),
    );
  });
});
