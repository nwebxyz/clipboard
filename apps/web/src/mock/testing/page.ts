import { create } from '@bufbuild/protobuf';
import {
  DeviceInfo_Client,
  DeviceInfo_Os,
  DeviceInfo_Type,
  DeviceInfoSchema,
} from '@clipboard/proto-gen';
import { expect } from 'vitest';
import { uniqueFruitName } from '@clipboard/protocol';
import { createEngine } from '../../client/engine';
import { createMemoryDeviceStore } from '../../client/identity';
import { createTestClock } from '../../client/testing/clock';
import { until } from '../../client/testing/items';
import type { ClipboardState, Engine, MemberView } from '../../client/types';
import { createMockBackend } from '../index';

/*
 * For the script's tests: the page as the app makes it on the mock backend
 * (createMockBackend, then the engine on its deps, then `start`), on a test
 * clock, and ways to find the fake devices by name.
 */

export async function openPage(search = '') {
  const clock = createTestClock();
  const store = createMemoryDeviceStore();
  const backend = await createMockBackend({ search, store, clock });
  const page = createEngine({
    ...backend.deps,
    deviceInfo: (name) =>
      create(DeviceInfoSchema, {
        name,
        type: DeviceInfo_Type.DESKTOP,
        os: DeviceInfo_Os.MACOS,
        client: DeviceInfo_Client.CHROME,
      }),
    makeName: () => 'Mango',
    uniqueName: uniqueFruitName,
  });
  backend.start(page);
  await page.start();
  return { clock, store, backend, page };
}

/** The card of the clipboard `ownerName` owns, if the page has one. */
export function ownedBy(
  page: Engine,
  ownerName: string,
): ClipboardState | undefined {
  return page
    .getState()
    .clipboards.find((c) => c.clipboard.owner?.info?.name === ownerName);
}

/** The owner card's latest row for the device named `name`, if any. */
export function rowNamed(
  page: Engine,
  id: string,
  name: string,
): MemberView | undefined {
  const c = page.getState().clipboards.find((x) => x.clipboard.id === id);
  return c?.members.filter((m) => m.member.info?.name === name).at(-1);
}

/** The ID of the device named `name` on this network. */
export function nearbyId(page: Engine, name: string): string {
  const d = page.getState().nearby.find((x) => x.info?.name === name);
  if (d === undefined) {
    throw new Error(`${name} is not on this network`);
  }
  return d.id;
}

/**
 * Moves the test clock on until `check` passes; returns how long that took,
 * so a test can say something happened only after a delay. Only a lower
 * bound holds: the clock keeps moving while the engines work, so a loaded
 * machine measures more.
 */
export async function elapsedUntil(
  clock: ReturnType<typeof createTestClock>,
  check: () => void,
): Promise<number> {
  const from = clock.now();
  await until(clock, check);
  return clock.now() - from;
}

/** A row that exists: fails the check while it doesn't. */
export function present<T>(x: T | undefined): T {
  expect(x).toBeDefined();
  return x!;
}
