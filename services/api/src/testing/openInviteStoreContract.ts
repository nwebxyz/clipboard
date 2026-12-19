import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { OpenInvite, OpenInviteStore } from '../stores/openInvites';

/*
 * What every OpenInviteStore does, run against each implementation: memory
 * in the unit tests, Redis in the integration tests. The index is global, so
 * each implementation gets a fresh one and times are the test's own.
 */

export function describeOpenInviteStore(
  name: string,
  open: () => Promise<{ invites: OpenInviteStore; close(): Promise<void> }>,
): void {
  describe(`OpenInviteStore: ${name}`, () => {
    let invites: OpenInviteStore;
    let close: () => Promise<void>;
    let n = 0;
    const invite = (): OpenInvite => {
      n++;
      return { clipboardId: `c${n}`, memberId: `m${n}`, deviceId: `d${n}` };
    };

    beforeAll(async () => {
      ({ invites, close } = await open());
    });
    afterAll(async () => {
      await close();
    });

    test('due lists the invites confirmed longest ago, up to a limit', async () => {
      const [a, b, c] = [invite(), invite(), invite()];
      await invites.add(b, 2000);
      await invites.add(a, 1000);
      await invites.add(c, 3000);
      expect(await invites.due(999, 10)).toEqual([]);
      expect(await invites.due(2000, 10)).toEqual([a, b]);
      expect(await invites.due(3000, 1)).toEqual([a]);
      for (const x of [a, b, c]) {
        await invites.remove(x);
      }
    });

    test('seen moves an invite later, and only one still in the index', async () => {
      const [a, b] = [invite(), invite()];
      await invites.add(a, 1000);
      await invites.seen(a, 5000);
      await invites.seen(b, 1000);
      expect(await invites.due(4999, 10)).toEqual([]);
      expect(await invites.due(5000, 10)).toEqual([a]);
      await invites.remove(a);
      expect(await invites.due(10_000, 10)).toEqual([]);
    });
  });
}
