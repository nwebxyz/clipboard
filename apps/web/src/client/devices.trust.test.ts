import type { Interceptor } from '@connectrpc/connect';
import { randomBytes } from '@clipboard/crypto';
import { describe, expect, test, vi } from 'vitest';
import {
  prepareDevice,
  startDevice,
  trustEachOther,
} from '../mock/testing/devices.js';
import { createTestWorld } from '../mock/testing/world.js';
import { clipboardOf } from './testing/engine.js';
import { CHECK_CODE, joinAndReveal, rowOf } from './testing/joining.js';
import type { Engine } from './types.js';

/*
 * Ruling V15 (docs/joining.md, "My devices"): a device signs the key it
 * reveals only when it trusts the owner device. Unsigned, even an owner that
 * trusts it shows the code and waits for Trust & accept, so the device's
 * Trust <owner device> always has a code to compare.
 */

const MINUTE = 60_000;

/** The signatures a device sends with RevealJoin; `strip` drops them on the way. */
function reveals(strip = false) {
  const sent: (Uint8Array | undefined)[] = [];
  const intercept: Interceptor = (next) => (req) => {
    if (req.method.name === 'RevealJoin') {
      const m = req.message as { keySignature?: Uint8Array };
      sent.push(m.keySignature);
      if (strip) delete m.keySignature;
    }
    return next(req);
  };
  return { sent, intercept };
}

/** Mango trusts Work MacBook; Work MacBook doesn't trust Mango. */
async function halfTrust(world: ReturnType<typeof createTestWorld>) {
  const macbook = await prepareDevice('Work MacBook');
  const mango = await prepareDevice('Mango', [macbook]);
  const owner = await startDevice(world, mango);
  const { sent, intercept } = reveals();
  const device = await startDevice(world, macbook, { intercept });
  return { mango, macbook, owner, device, sent };
}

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

describe('the member signature', () => {
  test('half trust: unsigned, so the owner shows the code and waits for Trust & accept', async () => {
    const world = createTestWorld();
    const { mango, owner, device, sent } = await halfTrust(world);
    const id = await owner.startClipboard([]);

    const { row, shown } = await codesShown(owner, device, id);
    expect(sent).toEqual([undefined]);
    expect(row).toMatchObject({ newDevice: true, checkCode: shown });
    expect(row.warning).toBeUndefined();
    expect(clipboardOf(device, id).join?.trustOwnerPrompt).toEqual({
      deviceId: mango.deviceId,
      name: 'Mango',
    });
    await world.clock.advance(MINUTE);
    expect(world.server.debug.calls('AcceptJoin')).toBe(0);

    await owner.trustAndAccept(id, row.member.id);
    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join?.phase).toBe('joined'),
    );
    await device.trustOwner(id);

    // Both trust each other now: the next one joins with no click, signed.
    const next = await owner.startClipboard([]);
    await vi.waitFor(() =>
      expect(clipboardOf(device, next).join?.phase).toBe('joined'),
    );
    expect(sent).toHaveLength(2);
    expect(sent[1]).toHaveLength(64);
    expect(world.server.debug.calls('AcceptJoin')).toBe(2);
  });

  test('half trust with a swapped owner key: the two codes differ', async () => {
    const world = createTestWorld();
    const { mango, owner, device } = await halfTrust(world);
    world.server.debug.patchDevice(mango.deviceId, {
      signingPublicKey: randomBytes(32),
    });
    await vi.waitFor(() =>
      expect(
        device.getState().myDevices.find((d) => d.id === mango.deviceId)
          ?.signingPublicKey,
      ).not.toEqual(mango.signingPublicKey),
    );
    const id = await owner.startClipboard([]);

    const { row, shown } = await codesShown(owner, device, id);
    expect(row.checkCode).not.toBe(shown);
    await world.clock.advance(MINUTE);
    expect(world.server.debug.calls('AcceptJoin')).toBe(0);
  });

  test('trusted both ways: signed, and joined with no click', async () => {
    const world = createTestWorld();
    const mango = await prepareDevice('Mango');
    const macbook = await prepareDevice('Work MacBook');
    await trustEachOther(mango, macbook);
    const owner = await startDevice(world, mango);
    const { sent, intercept } = reveals();
    const device = await startDevice(world, macbook, { intercept });
    const id = await owner.startClipboard([]);

    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join?.phase).toBe('joined'),
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]).toHaveLength(64);
    expect(world.server.debug.calls('AcceptJoin')).toBe(1);
  });

  test('a signature the server drops only makes it a manual check, which counts toward the limit', async () => {
    const world = createTestWorld();
    const mango = await prepareDevice('Mango');
    const macbook = await prepareDevice('Work MacBook');
    await trustEachOther(mango, macbook);
    const owner = await startDevice(world, mango);
    const { intercept } = reveals(true);
    const device = await startDevice(world, macbook, { intercept });
    const id = await owner.startClipboard([]);

    const { row, shown } = await codesShown(owner, device, id);
    expect(row).toMatchObject({ newDevice: true, checkCode: shown });
    expect(row.warning).toBeUndefined();
    await world.clock.advance(MINUTE);
    expect(world.server.debug.calls('AcceptJoin')).toBe(0);

    // Undecided, it counts: two code joins more and the next needs a click.
    const code = clipboardOf(owner, id).clipboard.code;
    for (const name of ['Kiwi', 'Lychee']) {
      const joiner = await world.device({ name });
      const code4 = await joinAndReveal(joiner, id, code);
      await vi.waitFor(() =>
        expect(rowOf(owner, id, joiner).checkCode).toBe(code4),
      );
    }
    const plum = await world.device({ name: 'Plum' });
    await plum.joinByCode(code);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, plum).needsClick).toBe(true),
    );
  });
});
