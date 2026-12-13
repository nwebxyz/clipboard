import {
  Item_Kind,
  Item_State,
  Member_Status,
  Member_Via,
  MemberState,
} from '@clipboard/proto-gen';
import { describe, expect, test } from 'vitest';
import { until } from '../client/testing/items.js';
import { CHECK_CODE } from '../client/testing/joining.js';
import {
  elapsedUntil,
  nearbyId,
  openPage,
  ownedBy,
  present,
  rowNamed,
} from './testing/page.js';
import { SAM } from './user.js';

/*
 * The mock's script (the spec's "The mock" table): what the fake devices do
 * when the page opens and when its user starts a clipboard or invites
 * someone. The fake devices are engines of their own; the page is the app's
 * engine on the mock backend.
 */

const SECOND = 1000;

const kinds = (items: { item: { kind: Item_Kind } }[]) =>
  items.map((i) => i.item.kind).sort((a, b) => a - b);

describe('the mock script', () => {
  test("logged in at start: in Sam's iPhone's clipboard with a photo and a link; Work MacBook's waits", async () => {
    const { clock, page, store } = await openPage();
    expect(page.getState().user).toEqual(SAM);

    await until(clock, () => {
      const phone = present(ownedBy(page, "Sam's iPhone"));
      expect(phone.role).toBe('member');
      expect(phone.join?.phase).toBe('joined');
      expect(phone.items.every((i) => i.readable)).toBe(true);
      expect(kinds(phone.items)).toEqual([Item_Kind.TEXT, Item_Kind.IMAGE]);
    });
    // Joined by itself: the code still shown, nothing to trust.
    const phone = ownedBy(page, "Sam's iPhone")!;
    expect(phone.join?.checkCode).toMatch(CHECK_CODE);
    expect(phone.join?.trustOwnerPrompt).toBeUndefined();
    const trusted = (await store.load())?.trusted.map((t) => t.name);
    expect(trusted).toEqual(["Sam's iPhone"]);

    const macbook = present(ownedBy(page, 'Work MacBook'));
    expect(macbook.clipboard.ownerState).toBe(MemberState.INACTIVE);
    expect(macbook.join).toEqual({ phase: 'ended', error: 'owner-inactive' });
    // It stays that way: nothing ends an inactive owner in the mock.
    await clock.advance(5 * 60 * SECOND);
    expect(ownedBy(page, 'Work MacBook')?.join).toEqual({
      phase: 'ended',
      error: 'owner-inactive',
    });
  });

  test("logged in, starting clipboards: Sam's iPhone joins with no click, and Home PC asks to be trusted in each", async () => {
    const { clock, page } = await openPage();
    const id = await page.startClipboard([]);

    await until(clock, () => {
      const phone = present(rowNamed(page, id, "Sam's iPhone"));
      expect(phone.member.status).toBe(Member_Status.JOINED);
      expect(phone.member.via).toBe(Member_Via.ACCOUNT);
      expect(phone.warning).toBeUndefined();
    });
    // Another clipboard while the first request waits: Home PC asks to join
    // that one too, by itself.
    const next = await page.startClipboard([]);
    await until(clock, () => {
      for (const c of [id, next]) {
        const pc = present(rowNamed(page, c, 'Home PC'));
        expect(pc.member.status).toBe(Member_Status.PENDING);
        expect(pc.newDevice).toBe(true);
        expect(pc.checkCode).toMatch(CHECK_CODE);
      }
    });
    const pc = page
      .getState()
      .myDevices.find((d) => d.info?.name === 'Home PC');
    expect(pc?.online).toBe(true);
  });

  test('anonymous, starting a clipboard: Lychee asks to join with the code after 4 s', async () => {
    const { clock, page } = await openPage('?user=anonymous');
    expect(page.getState().user).toBeNull();
    const id = await page.startClipboard([]);

    const waited = await elapsedUntil(clock, () => {
      const row = present(rowNamed(page, id, 'Lychee'));
      expect(row.member.status).toBe(Member_Status.PENDING);
      expect(row.member.via).toBe(Member_Via.CODE);
      expect(row.checkCode).toMatch(CHECK_CODE);
    });
    expect(waited).toBeGreaterThanOrEqual(4 * SECOND);
  });

  test('inviting Kiwi: it accepts after 2 s, and once let in downloads and sends back a text and a file', async () => {
    const { clock, page } = await openPage('?user=anonymous');
    const report = new File([new Uint8Array(1000)], 'report.pdf', {
      type: 'application/pdf',
    });
    const id = await page.startClipboard([{ kind: 'file', file: report }]);
    await page.invite(nearbyId(page, 'Kiwi'), id);

    const waited = await elapsedUntil(clock, () =>
      expect(rowNamed(page, id, 'Kiwi')?.awaitingLetIn).toBe(true),
    );
    expect(waited).toBeGreaterThanOrEqual(2 * SECOND);
    const kiwi = rowNamed(page, id, 'Kiwi')!.member.id;
    await page.letIn(id, kiwi);

    await until(clock, () => {
      const c = present(
        page.getState().clipboards.find((x) => x.clipboard.id === id),
      );
      const mine = present(c.items.find((i) => i.mine));
      const reader = mine.item.readers.find((r) => r.memberId === kiwi);
      expect(reader?.downloadedAt).toBeDefined();
      const back = c.items.filter((i) => !i.mine);
      expect(back.map((i) => i.item.memberId)).toEqual([kiwi, kiwi]);
      expect(kinds(back)).toEqual([Item_Kind.FILE, Item_Kind.TEXT]);
      expect(back.every((i) => i.item.state === Item_State.READY)).toBe(true);
      expect(back.every((i) => i.readable)).toBe(true);
    });
  });

  test('inviting Plum: it declines, then invites you to its own clipboard', async () => {
    const { clock, page } = await openPage('?user=anonymous');
    const id = await page.startClipboard([]);
    await page.invite(nearbyId(page, 'Plum'), id);

    const waited = await elapsedUntil(clock, () =>
      expect(rowNamed(page, id, 'Plum')?.member.status).toBe(
        Member_Status.DECLINED,
      ),
    );
    expect(waited).toBeGreaterThanOrEqual(2 * SECOND);
    expect(ownedBy(page, 'Plum')).toBeUndefined();

    await until(clock, () => {
      const invite = present(ownedBy(page, 'Plum'));
      expect(invite.role).toBe('member');
      const own = present(invite.clipboard.members.at(-1));
      expect(own.via).toBe(Member_Via.INVITE);
      expect(invite.join?.checkCode).toMatch(CHECK_CODE);
    });
  });
});
