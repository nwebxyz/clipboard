import { timestampMs } from '@bufbuild/protobuf/wkt';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { CodeStore } from '../stores/codes';

/*
 * What every CodeStore does, run against each implementation: memory in the
 * unit tests, Redis in the integration tests. Codes expire on the real clock
 * (Redis keeps the time), so the expiry tests use short lifetimes.
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function describeCodeStore(
  name: string,
  open: () => Promise<{ codes: CodeStore; close(): Promise<void> }>,
): void {
  describe(`CodeStore: ${name}`, () => {
    let codes: CodeStore;
    let close: () => Promise<void>;
    let n = 0;
    const fresh = () =>
      `C${++n}${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
    const later = () => Date.now() + 60_000;

    beforeAll(async () => {
      ({ codes, close } = await open());
    });
    afterAll(async () => {
      await close();
    });

    test('a claimed code belongs to its clipboard and no other', async () => {
      const code = fresh();
      expect(await codes.claim(code, 'clip-a', later())).toBe(true);
      expect(await codes.claim(code, 'clip-b', later())).toBe(false);
      const record = await codes.get(code);
      expect(record?.code).toBe(code);
      expect(record?.clipboardId).toBe('clip-a');
      expect(record?.expiresAt).toBeUndefined();
      expect(await codes.get(fresh())).toBeUndefined();
    });

    test('a retired code is a tombstone until it cools down, then free', async () => {
      const code = fresh();
      await codes.claim(code, 'clip-a', later());
      const until = Date.now() + 150;
      await codes.retire(code, 'clip-a', until);
      const tombstone = await codes.get(code);
      expect(tombstone?.code).toBe(code);
      expect(tombstone?.clipboardId).toBeUndefined();
      expect(timestampMs(tombstone!.expiresAt!)).toBe(until);
      expect(await codes.claim(code, 'clip-b', later())).toBe(false);
      await sleep(250);
      expect(await codes.get(code)).toBeUndefined();
      expect(await codes.claim(code, 'clip-b', later())).toBe(true);
    });

    test('retire and release touch only the asking clipboard’s code', async () => {
      const code = fresh();
      await codes.claim(code, 'clip-a', later());
      await codes.retire(code, 'clip-b', Date.now() + 60_000);
      await codes.release(code, 'clip-b');
      expect((await codes.get(code))?.clipboardId).toBe('clip-a');
      await codes.retire(code, 'clip-a', Date.now() + 60_000);
      // A tombstone belongs to no clipboard: neither call frees it.
      await codes.release(code, 'clip-a');
      await codes.retire(code, 'clip-a', Date.now() + 1);
      expect(await codes.get(code)).toMatchObject({ code });
      expect((await codes.get(code))?.clipboardId).toBeUndefined();
    });

    test('a released code is free at once', async () => {
      const code = fresh();
      await codes.claim(code, 'clip-a', later());
      await codes.release(code, 'clip-a');
      expect(await codes.get(code)).toBeUndefined();
      expect(await codes.claim(code, 'clip-b', later())).toBe(true);
    });

    test('an in-use code lasts until the time it was claimed for', async () => {
      const code = fresh();
      await codes.claim(code, 'clip-a', Date.now() + 150);
      expect(await codes.get(code)).toBeDefined();
      await sleep(250);
      expect(await codes.get(code)).toBeUndefined();
    });

    test('concurrent claims of one code: exactly one wins', async () => {
      const code = fresh();
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          codes.claim(code, `clip-${i}`, later()),
        ),
      );
      expect(results.filter(Boolean)).toHaveLength(1);
    });
  });
}
