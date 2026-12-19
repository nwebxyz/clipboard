import { Code, ConnectError } from '@connectrpc/connect';
import { checkCode, randomBytes } from '@clipboard/crypto';
import {
  ClipboardError_Reason,
  ClipboardErrorSchema,
  Member_Status,
  Member_Via,
  MemberState,
} from '@clipboard/proto-gen';
import { formatCode } from '@clipboard/protocol';
import { PRESENCE_TTL } from '@clipboard/config';
import { describe, expect, test, vi } from 'vitest';
import {
  ownDevices,
  prepareDevice,
  startDevice,
  trustEachOther,
} from '../mock/testing/devices';
import {
  createTestWorld,
  MOCK_LOGIN_DELAY_MS,
  SAM,
} from '../mock/testing/world';
import { clipboardOf } from './testing/engine';
import { itemOf, itemsOf, until } from './testing/items';
import { CHECK_CODE, codesShown, deviceIdOf, rowOf } from './testing/joining';
import type { Engine } from './types';

/*
 * Own devices (docs/joining.md, "My devices"; docs/transfer-protocol.md, "My
 * devices"), login and logout (docs/devices.md): two of Sam's devices, Mango
 * owning and Work MacBook joining.
 */

const MINUTE = 60_000;

const listed = (e: Engine, deviceId: string) =>
  e.getState().myDevices.find((d) => d.id === deviceId);

describe('own devices', () => {
  test('trusted both ways: joins with no click, and both show the check code', async () => {
    const world = createTestWorld();
    const { owner, device } = await ownDevices(world, { trusted: true });
    const id = await owner.startClipboard([{ kind: 'text', text: 'hello' }]);

    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join?.phase).toBe('joined'),
    );
    expect(clipboardOf(device, id).role).toBe('member');
    await vi.waitFor(() =>
      expect(rowOf(owner, id, device).member.status).toBe(Member_Status.JOINED),
    );
    const { row, shown } = await codesShown(owner, device, id);
    expect(row.member.via).toBe(Member_Via.ACCOUNT);
    expect(row.newDevice).toBe(false);
    expect(row.checkCode).toBe(shown);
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
    expect(clipboardOf(device, id).join).not.toHaveProperty('trustOwnerPrompt');
    expect(world.server.debug.calls('AcceptJoin')).toBe(0);
  });

  test('trusting: each side trusts the other only through its own Trust & accept, then they join by themselves', async () => {
    const world = createTestWorld();
    const { mango, macbook, owner, device } = await ownDevices(world);
    const id = await owner.startClipboard([]);
    const { row } = await codesShown(owner, device, id);

    await owner.trustAndAccept(id, row.member.id);
    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join?.phase).toBe('joined'),
    );
    expect((await mango.stored()).trusted).toEqual([macbook.trusted]);
    // Joining never trusts the owner device.
    expect((await macbook.stored()).trusted).toEqual([]);

    // Its own Trust & accept, the first time Mango joins one of its clipboards.
    const back = await device.startClipboard([]);
    const asked = await codesShown(device, owner, back);
    expect(asked.row).toMatchObject({ newDevice: true });
    expect(asked.row.checkCode).toBe(asked.shown);
    await device.trustAndAccept(back, asked.row.member.id);
    expect((await macbook.stored()).trusted).toEqual([mango.trusted]);

    const next = await owner.startClipboard([]);
    await vi.waitFor(() =>
      expect(clipboardOf(device, next).join?.phase).toBe('joined'),
    );
    const later = await codesShown(owner, device, next);
    expect(later.row.checkCode).toBe(later.shown);
    expect(later.row.newDevice).toBe(false);
    expect(world.server.debug.calls('AcceptJoin')).toBe(3);
  });

  test('a signing key the server swapped, owner device not trusted: joins by itself, with two codes', async () => {
    const world = createTestWorld();
    // Mango trusts Work MacBook; Work MacBook doesn't trust Mango.
    const macbook = await prepareDevice('Work MacBook');
    const mango = await prepareDevice('Mango', [macbook]);
    const owner = await startDevice(world, mango);
    const device = await startDevice(world, macbook);
    const fake = randomBytes(32);
    world.server.debug.patchDevice(mango.deviceId, { signingPublicKey: fake });
    await vi.waitFor(() =>
      expect(listed(device, mango.deviceId)?.signingPublicKey).toEqual(fake),
    );
    const id = await owner.startClipboard([]);

    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join?.phase).toBe('joined'),
    );
    const { row, shown } = await codesShown(owner, device, id);
    expect(row.checkCode).not.toBe(shown);
    expect(clipboardOf(device, id).join?.warning).toBeUndefined();
  });

  test('a signing key the server swapped, owner device trusted: a warning and no join, until its user types the code', async () => {
    const world = createTestWorld();
    const { mango, owner, device } = await ownDevices(world, { trusted: true });
    const fake = randomBytes(32);
    world.server.debug.patchDevice(mango.deviceId, { signingPublicKey: fake });
    await vi.waitFor(() =>
      expect(listed(device, mango.deviceId)?.signingPublicKey).toEqual(fake),
    );
    const id = await owner.startClipboard([]);

    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join).toEqual({
        phase: 'ended',
        warning: 'key-changed',
        how: 'account',
      }),
    );
    await world.clock.advance(MINUTE);
    expect(world.server.debug.calls('RequestJoin')).toBe(0);
    expect(clipboardOf(device, id).role).toBe('none');

    // Its user can still join with the code: the warning stays, and the
    // codes differ.
    const code = formatCode(clipboardOf(owner, id).clipboard.code);
    expect(await device.joinByCode(code)).toBe(id);
    const { row, shown } = await codesShown(owner, device, id);
    expect(row.member.via).toBe(Member_Via.ACCOUNT);
    expect(row.checkCode).not.toBe(shown);
    expect(clipboardOf(device, id).join?.warning).toBe('key-changed');
  });

  test('an own-device start that failed on its way shows why, and does not start again by itself', async () => {
    const world = createTestWorld();
    const mango = await prepareDevice('Mango');
    const macbook = await prepareDevice('Work MacBook');
    const owner = await startDevice(world, mango);
    // Only the first request fails: a second one would reach the server.
    let requests = 0;
    const device = await startDevice(world, macbook, {
      intercept: (next) => async (req) => {
        if (req.method.name !== 'RequestJoin') {
          return next(req);
        }
        requests++;
        if (requests > 1) {
          return next(req);
        }
        throw new ConnectError('The call dropped.', Code.Unavailable);
      },
    });
    const id = await owner.startClipboard([]);

    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join).toEqual({
        phase: 'ended',
        error: 'failed',
        how: 'account',
      }),
    );
    // Later snapshots of the open clipboard don't start it again.
    await owner.extend(id);
    await world.clock.advance(MINUTE);
    expect(clipboardOf(device, id).join?.error).toBe('failed');
    expect(requests).toBe(1);
    expect(world.server.debug.calls('RequestJoin')).toBe(0);
  });

  test.each([
    ['fails on its way', 'failed'],
    ['is refused', 'too-many-requests'],
  ] as const)(
    'a code join on a changed-key card that %s keeps the warning',
    async (_, error) => {
      const world = createTestWorld();
      const mango = await prepareDevice('Mango');
      const macbook = await prepareDevice('Work MacBook');
      await trustEachOther(mango, macbook);
      const owner = await startDevice(world, mango);
      const device = await startDevice(world, macbook, {
        intercept: (next) => async (req) => {
          if (req.method.name !== 'RequestJoin') {
            return next(req);
          }
          if (error === 'failed') {
            throw new ConnectError('The call dropped.', Code.Unavailable);
          }
          throw new ConnectError(
            'Too many.',
            Code.ResourceExhausted,
            undefined,
            [
              {
                desc: ClipboardErrorSchema,
                value: { reason: ClipboardError_Reason.TOO_MANY_REQUESTS },
              },
            ],
          );
        },
      });
      const fake = randomBytes(32);
      world.server.debug.patchDevice(mango.deviceId, {
        signingPublicKey: fake,
      });
      await vi.waitFor(() =>
        expect(listed(device, mango.deviceId)?.signingPublicKey).toEqual(fake),
      );
      const id = await owner.startClipboard([]);
      await vi.waitFor(() =>
        expect(clipboardOf(device, id).join?.warning).toBe('key-changed'),
      );

      const code = formatCode(clipboardOf(owner, id).clipboard.code);
      const joined = device.joinByCode(code);
      if (error === 'failed') {
        await expect(joined).rejects.toThrow();
      } else {
        expect(await joined).toBe(id);
      }
      expect(clipboardOf(device, id).join).toEqual({
        phase: 'ended',
        error,
        warning: 'key-changed',
        how: 'account',
      });
    },
  );

  test('a rejected own device does not ask again by itself, and asks again with the code', async () => {
    const world = createTestWorld();
    const { owner, device } = await ownDevices(world);
    const id = await owner.startClipboard([]);
    const { row } = await codesShown(owner, device, id);

    await owner.reject(id, row.member.id);
    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join?.error).toBe('rejected'),
    );
    // The ended entry goes after PRESENCE_TTL; the clipboard is still there.
    await world.clock.advance(PRESENCE_TTL + MINUTE);
    await vi.waitFor(() =>
      expect(clipboardOf(owner, id).clipboard.members).toEqual([]),
    );
    expect(world.server.debug.calls('RequestJoin')).toBe(1);

    // Typing the code asks again, the own-device way.
    const code = formatCode(clipboardOf(owner, id).clipboard.code);
    expect(await device.joinByCode(code)).toBe(id);
    const again = await codesShown(owner, device, id);
    expect(again.row.member.via).toBe(Member_Via.ACCOUNT);
    expect(again.row.newDevice).toBe(true);
    expect(again.row.checkCode).toBe(again.shown);
    await owner.trustAndAccept(id, again.row.member.id);
    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join?.phase).toBe('joined'),
    );
  });

  test('typing the code of an own clipboard goes the own-device way: one code with both signing keys, accepted by itself when trusted', async () => {
    const world = createTestWorld();
    const { mango, macbook, owner, device } = await ownDevices(world, {
      trusted: true,
    });
    const id = await owner.startClipboard([]);
    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join?.phase).toBe('joined'),
    );
    await owner.removeMember(id, rowOf(owner, id, device).member.id);
    await vi.waitFor(() => expect(clipboardOf(device, id).role).toBe('none'));
    await world.clock.advance(MINUTE);
    expect(world.server.debug.calls('RequestJoin')).toBe(1);

    const code = formatCode(clipboardOf(owner, id).clipboard.code);
    expect(await device.joinByCode(code)).toBe(id);
    await vi.waitFor(() => {
      expect(clipboardOf(device, id).join?.phase).toBe('joined');
      expect(rowOf(owner, id, device).member.status).toBe(Member_Status.JOINED);
    });
    const { row, shown } = await codesShown(owner, device, id);
    expect(row.member.via).toBe(Member_Via.ACCOUNT);
    expect(row.checkCode).toBe(shown);
    expect(world.server.debug.calls('AcceptJoin')).toBe(2);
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
  });

  test('a signed-in device lists the clipboards newest first, by when each started', async () => {
    const world = createTestWorld();
    const papaya = await world.device({ name: 'Papaya' });
    const { owner, device } = await ownDevices(world, { trusted: true });
    const stranger = await papaya.startClipboard([]);
    await world.clock.advance(MINUTE);
    const account = await owner.startClipboard([]);
    await vi.waitFor(() =>
      expect(clipboardOf(device, account).join?.phase).toBe('joined'),
    );
    await world.clock.advance(MINUTE);
    const own = await device.startClipboard([]);
    await world.clock.advance(MINUTE);

    // Joined last, started first: it goes last once the stream says when.
    const code = formatCode(clipboardOf(papaya, stranger).clipboard.code);
    expect(await device.joinByCode(code)).toBe(stranger);
    await vi.waitFor(() =>
      expect(rowOf(papaya, stranger, device).checkCode).toMatch(CHECK_CODE),
    );
    await papaya.approve(stranger, rowOf(papaya, stranger, device).member.id);
    await vi.waitFor(() =>
      expect(clipboardOf(device, stranger).join?.phase).toBe('joined'),
    );
    const ids = device.getState().clipboards.map((c) => c.clipboard.id);
    expect(ids).toEqual([own, account, stranger]);
  });

  test('the engine has no Trust <owner device>', async () => {
    const world = createTestWorld();
    const { device } = await ownDevices(world);
    expect('trustOwner' in device).toBe(false);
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
