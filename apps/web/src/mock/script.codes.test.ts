import { Item_Kind, Item_State, Member_Status } from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import { clipboardOf } from '../client/testing/engine.js';
import { settle } from '../client/testing/items.js';
import { CHECK_CODE } from '../client/testing/joining.js';
import { elapsedUntil, openPage } from './testing/page.js';

/*
 * The mock script's codes (the spec's "The mock" table): ABC-000 to ABC-003
 * are Papaya's clipboard waiting, closed, full and not found; any other
 * valid code is a fresh Papaya clipboard that lets you in.
 */

const SECOND = 1000;
const MINUTE = 60 * SECOND;

describe('the mock script, joining with a code', () => {
  test("ABC-000: Papaya's clipboard, still waiting after 5 minutes", async () => {
    const { clock, page } = await openPage('?user=anonymous');
    const id = await page.joinByCode('ABC-000');

    const waiting = () => {
      const c = clipboardOf(page, id);
      expect(c.clipboard.owner?.info?.name).toBe('Papaya');
      expect(c.join?.phase).toBe('revealed');
      expect(c.join?.checkCode).toMatch(CHECK_CODE);
      expect(c.clipboard.members.at(-1)?.status).toBe(Member_Status.PENDING);
    };
    await vi.waitFor(waiting);
    await clock.advance(5 * MINUTE);
    waiting();
  });

  test('ABC-001, ABC-002 and ABC-003: closed, full and not found', async () => {
    const { page } = await openPage('?user=anonymous');

    const closed = await page.joinByCode('abc-001');
    expect(clipboardOf(page, closed).join?.error).toBe('closed');

    const full = await page.joinByCode('ABC-002');
    await vi.waitFor(() =>
      expect(clipboardOf(page, full).join?.error).toBe('full'),
    );
    expect(clipboardOf(page, full).clipboard.owner?.info?.name).toBe('Papaya');

    const missing = await page.joinByCode('ABC 003');
    expect(clipboardOf(page, missing).join?.error).toBe('not-found');
    // And again: no clipboard comes for it later.
    const again = await page.joinByCode('ABC-003');
    expect(clipboardOf(page, again).join?.error).toBe('not-found');
  });

  test('any other code: Papaya lets you in after 2 s, with a file, a secret and one still uploading', async () => {
    const { clock, page } = await openPage('?user=anonymous');
    const id = await page.joinByCode('XYZ-123');
    expect(clipboardOf(page, id).clipboard.owner?.info?.name).toBe('Papaya');
    await vi.waitFor(() =>
      expect(clipboardOf(page, id).join?.phase).toBe('revealed'),
    );

    const waited = await elapsedUntil(clock, () =>
      expect(clipboardOf(page, id).join?.phase).toBe('joined'),
    );
    expect(waited).toBeGreaterThanOrEqual(2 * SECOND);

    await vi.waitFor(() => {
      const items = clipboardOf(page, id).items;
      expect(items.map((i) => i.item.kind)).toEqual([
        Item_Kind.FILE,
        Item_Kind.SECRET,
        Item_Kind.FILE,
      ]);
      expect(items.map((i) => i.item.state)).toEqual([
        Item_State.READY,
        Item_State.READY,
        Item_State.UPLOADING,
      ]);
      expect(items.slice(0, 2).every((i) => i.readable)).toBe(true);
    });
    const shown = page.revealSecret(clipboardOf(page, id).items[1]!.item.id);
    expect(await settle(clock, shown)).toMatch(/\S/);
  });
});
