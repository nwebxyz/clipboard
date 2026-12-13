import { checkCode } from '@clipboard/crypto';
import { Member_Status } from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import {
  type PreparedDevice,
  prepareDevice,
  startDevice,
  trustEachOther,
} from '../mock/testing/devices.js';
import { createTestWorld, type TestWorld } from '../mock/testing/world.js';
import { clipboardOf } from './testing/engine.js';
import { codesShown, reveals, rowOf } from './testing/joining.js';
import type { Engine, MemberView } from './types.js';

/*
 * The member signature and the check code of an own-device join
 * (docs/joining.md, "My devices"): a device always signs the key it reveals,
 * and the owner accepts it by itself only when it trusts the device and the
 * signature checks out against the trusted key. Both sides show the code for
 * every own-device join, for as long as the clipboard is open, so a device
 * that doesn't trust the owner yet always has a code to compare its
 * Trust <owner device> with.
 */

const MINUTE = 60_000;

/** Mango trusts Work MacBook; Work MacBook doesn't trust Mango. */
async function halfTrust(world: TestWorld, edit?: 'drop' | 'flip') {
  const macbook = await prepareDevice('Work MacBook');
  const mango = await prepareDevice('Mango', [macbook]);
  const owner = await startDevice(world, mango);
  const { sent, intercept } = reveals(edit);
  const device = await startDevice(world, macbook, { intercept });
  return { mango, macbook, owner, device, sent };
}

/** Waits for the device to be in, then for both sides to show one code. */
async function joinedWithCode(owner: Engine, device: Engine, id: string) {
  await vi.waitFor(() => {
    expect(clipboardOf(device, id).join?.phase).toBe('joined');
    expect(rowOf(owner, id, device).member.status).toBe(Member_Status.JOINED);
  });
  const { row, shown } = await codesShown(owner, device, id);
  expect(row.checkCode).toBe(shown);
  return { row, shown };
}

/** The code the row's key makes with both devices' long-term signing keys. */
function withSigningKeys(
  owner: Engine,
  id: string,
  row: MemberView,
  keys: { owner: PreparedDevice; member: PreparedDevice },
) {
  return checkCode({
    clipboardId: id,
    ownerPublicKey: clipboardOf(owner, id).clipboard.ownerPublicKey,
    memberPublicKey: row.member.publicKey,
    ownerNonce: row.member.ownerNonce,
    signingKeys: {
      owner: keys.owner.signingPublicKey,
      member: keys.member.signingPublicKey,
    },
  });
}

/** A minute later, both sides still show `shown`. */
async function stillShown(
  world: TestWorld,
  owner: Engine,
  device: Engine,
  id: string,
  shown: string | undefined,
) {
  await world.clock.advance(MINUTE);
  expect(rowOf(owner, id, device).checkCode).toBe(shown);
  expect(clipboardOf(device, id).join?.checkCode).toBe(shown);
}

describe('an own-device join', () => {
  test("a device that doesn't trust the owner signs, is accepted by itself, and both show the code", async () => {
    const world = createTestWorld();
    const { mango, macbook, owner, device, sent } = await halfTrust(world);
    const id = await owner.startClipboard([]);

    const { row, shown } = await joinedWithCode(owner, device, id);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toHaveLength(64);
    expect(world.server.debug.calls('AcceptJoin')).toBe(1);
    expect(row.warning).toBeUndefined();
    expect(clipboardOf(device, id).join?.trustOwnerPrompt).toEqual({
      deviceId: mango.deviceId,
      name: 'Mango',
    });
    // Made with both long-term signing keys, for Trust Mango to compare.
    expect(
      await withSigningKeys(owner, id, row, { owner: mango, member: macbook }),
    ).toBe(shown);
    await stillShown(world, owner, device, id, shown);
  });

  test('trusted both ways: joined with no click, and both show the code', async () => {
    const world = createTestWorld();
    const mango = await prepareDevice('Mango');
    const macbook = await prepareDevice('Work MacBook');
    await trustEachOther(mango, macbook);
    const owner = await startDevice(world, mango);
    const { sent, intercept } = reveals();
    const device = await startDevice(world, macbook, { intercept });
    const id = await owner.startClipboard([]);

    const { row, shown } = await joinedWithCode(owner, device, id);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toHaveLength(64);
    expect(world.server.debug.calls('AcceptJoin')).toBe(1);
    expect(row).toMatchObject({ newDevice: false, needsClick: false });
    expect(clipboardOf(device, id).join?.trustOwnerPrompt).toBeUndefined();
    // Made with both long-term signing keys, as in every own-device join.
    expect(
      await withSigningKeys(owner, id, row, { owner: mango, member: macbook }),
    ).toBe(shown);
    await stillShown(world, owner, device, id, shown);
  });

  test.each([
    { who: 'trusts the owner', trusts: true },
    { who: 'trusts nobody', trusts: false },
  ])(
    'an owner that does not trust a device that $who: the code, then Trust & accept, and the code stays',
    async ({ trusts }) => {
      const world = createTestWorld();
      const mango = await prepareDevice('Mango');
      const macbook = await prepareDevice(
        'Work MacBook',
        trusts ? [mango] : [],
      );
      const owner = await startDevice(world, mango);
      const { sent, intercept } = reveals();
      const device = await startDevice(world, macbook, { intercept });
      const id = await owner.startClipboard([]);

      const { row, shown } = await codesShown(owner, device, id);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toHaveLength(64);
      expect(row).toMatchObject({ newDevice: true, checkCode: shown });
      expect(row.warning).toBeUndefined();
      await world.clock.advance(MINUTE);
      expect(world.server.debug.calls('AcceptJoin')).toBe(0);

      await owner.trustAndAccept(id, row.member.id);
      expect((await joinedWithCode(owner, device, id)).shown).toBe(shown);
      expect((await mango.stored()).trusted).toEqual([macbook.trusted]);
      await stillShown(world, owner, device, id, shown);
    },
  );

  test("a signature that doesn't check out against the trusted key: a changed key, not accepted by itself", async () => {
    const world = createTestWorld();
    const { owner, device, sent } = await halfTrust(world, 'flip');
    const id = await owner.startClipboard([]);

    await vi.waitFor(() =>
      expect(rowOf(owner, id, device)).toMatchObject({
        newDevice: true,
        warning: 'key-changed',
      }),
    );
    expect(sent[0]).toHaveLength(64);
    await world.clock.advance(MINUTE);
    expect(world.server.debug.calls('AcceptJoin')).toBe(0);
  });

  test('a signature the server drops: a new device, with no warning, until Trust & accept', async () => {
    const world = createTestWorld();
    const mango = await prepareDevice('Mango');
    const macbook = await prepareDevice('Work MacBook');
    await trustEachOther(mango, macbook);
    const owner = await startDevice(world, mango);
    const { intercept } = reveals('drop');
    const device = await startDevice(world, macbook, { intercept });
    const id = await owner.startClipboard([]);

    const { row, shown } = await codesShown(owner, device, id);
    expect(row).toMatchObject({ newDevice: true, checkCode: shown });
    expect(row.warning).toBeUndefined();
    await world.clock.advance(MINUTE);
    expect(world.server.debug.calls('AcceptJoin')).toBe(0);

    // Trust & accept lets it in, and the code stays.
    await owner.trustAndAccept(id, row.member.id);
    expect((await joinedWithCode(owner, device, id)).shown).toBe(shown);
  });
});

describe('Trust <owner device>', () => {
  test('trusts the owner and leaves the code shown; the next one joins by itself', async () => {
    const world = createTestWorld();
    const { mango, macbook, owner, device, sent } = await halfTrust(world);
    const id = await owner.startClipboard([]);
    const { shown } = await joinedWithCode(owner, device, id);

    await device.trustOwner(id);
    expect(clipboardOf(device, id).join?.trustOwnerPrompt).toBeUndefined();
    expect((await macbook.stored()).trusted).toEqual([mango.trusted]);
    await stillShown(world, owner, device, id, shown);

    // Both trust each other now: signed, no click, a code on both sides.
    const next = await owner.startClipboard([]);
    await joinedWithCode(owner, device, next);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toHaveLength(64);
    expect(clipboardOf(device, next).join?.trustOwnerPrompt).toBeUndefined();
    expect(world.server.debug.calls('AcceptJoin')).toBe(2);
  });
});
