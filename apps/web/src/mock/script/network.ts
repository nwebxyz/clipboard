import {
  Clipboard_State,
  DeviceInfo_Client,
  DeviceInfo_Os,
  DeviceInfo_Type,
  Item_Kind,
  Item_State,
} from '@clipboard/proto-gen';
import { formatCode } from '@clipboard/protocol';
import type { ClipboardState, Engine, ItemState } from '../../client/types.js';
import {
  after,
  type Cast,
  ELSEWHERE_IP,
  type FakeDevice,
  firstTime,
  PAGE_IP,
  watch,
} from './fakes.js';
import { kiwiReply } from './samples.js';

/*
 * The devices the page meets (the spec's "The mock" table), all anonymous:
 *
 * - Kiwi, on this network, accepts an invite after 2 s. Once let in, it
 *   downloads what it's given and sends back a text and a file.
 * - Plum, on this network, declines an invite after 2 s, and a few seconds
 *   later invites the page to its own clipboard. It lets the page in once
 *   the page accepts.
 * - Lychee, anywhere, asks to join a clipboard the page starts while logged
 *   out, with its code, after 4 s.
 *
 * They compare no codes: the script clicks for them. The page's engine still
 * makes every check.
 */

export const INVITE_ANSWER_MS = 2000;
const INVITE_BACK_MS = 3000;
export const LYCHEE_ASKS_MS = 4000;

const KIWI: FakeDevice = {
  name: 'Kiwi',
  info: {
    type: DeviceInfo_Type.DESKTOP,
    os: DeviceInfo_Os.WINDOWS,
    client: DeviceInfo_Client.EDGE,
  },
  ip: PAGE_IP,
};

const PLUM: FakeDevice = {
  name: 'Plum',
  info: {
    type: DeviceInfo_Type.MOBILE,
    os: DeviceInfo_Os.ANDROID,
    client: DeviceInfo_Client.CHROME,
  },
  ip: PAGE_IP,
};

const LYCHEE: FakeDevice = {
  name: 'Lychee',
  info: {
    type: DeviceInfo_Type.MOBILE,
    os: DeviceInfo_Os.ANDROID,
    client: DeviceInfo_Client.CHROME,
  },
  ip: ELSEWHERE_IP,
};

/** An invite this tab hasn't answered: on the card, not joined or ended. */
const isInvite = (c: ClipboardState) =>
  c.role === 'member' &&
  c.join !== undefined &&
  c.join.phase !== 'joined' &&
  c.join.phase !== 'ended';

/**
 * The tab's latest entry in the clipboard: an invite, and what follows it,
 * keep one. A fake device acts once per entry, so it answers a new invite to
 * the same clipboard again.
 */
const entryOf = (c: ClipboardState) =>
  `${c.clipboard.id}/${c.clipboard.members.at(-1)?.id ?? ''}`;

/** Kiwi: accepts, then downloads and sends back. */
export async function startKiwi(cast: Cast): Promise<void> {
  const kiwi = await cast.device(KIWI);
  const clicked = new Set<string>();
  const accepting = new Set<string>();
  const fetched = new Set<string>();
  const replied = new Set<string>();

  /** Anonymous, it's in one clipboard at a time: it leaves the others first. */
  async function accept(id: string) {
    for (const c of kiwi.getState().clipboards) {
      if (c.clipboard.id !== id && c.role === 'member') {
        await kiwi.leave(c.clipboard.id);
      }
    }
    await kiwi.acceptInvite(id);
  }

  async function fetchAndReply(c: ClipboardState, i: ItemState) {
    const { id, kind } = i.item;
    if (kind === Item_Kind.SECRET) await kiwi.revealSecret(id);
    else await kiwi.download(id, { kind: 'memory' });
    if (firstTime(replied, entryOf(c))) {
      await kiwi.addItems(c.clipboard.id, kiwiReply());
    }
  }

  watch(kiwi, (s) => {
    for (const c of s.clipboards) {
      const id = c.clipboard.id;
      // Past its limit of unfinished attempts (invites withdrawn before it
      // answered, say), it starts with a click.
      if (c.join?.phase === 'needs-click' && firstTime(clicked, entryOf(c))) {
        after(cast.clock, 0, () => kiwi.showCheckCode(id));
      }
      if (c.join?.phase === 'revealed' && firstTime(accepting, entryOf(c))) {
        after(cast.clock, INVITE_ANSWER_MS, () => accept(id));
      }
      if (c.join?.phase !== 'joined') continue;
      // Readable once the owner let it in.
      for (const i of c.items) {
        const ready = i.readable && i.item.state === Item_State.READY;
        if (!ready || i.mine || !firstTime(fetched, i.item.id)) continue;
        after(cast.clock, 0, () => fetchAndReply(c, i));
      }
    }
  });
}

/** Plum: declines, invites back, lets the page in. */
export async function startPlum(cast: Cast): Promise<void> {
  const plum = await cast.device(PLUM);
  const declining = new Set<string>();
  const lettingIn = new Set<string>();

  /** To Plum's own clipboard, started for it if Plum has none. */
  async function inviteBack(deviceId: string) {
    const own = plum
      .getState()
      .clipboards.find(
        (c) => c.role === 'owner' && c.clipboard.state === Clipboard_State.OPEN,
      );
    await plum.invite(deviceId, own?.clipboard.id ?? 'new');
  }

  watch(plum, (s) => {
    for (const c of s.clipboards) {
      const id = c.clipboard.id;
      if (c.role === 'owner') {
        for (const m of c.members) {
          if (m.awaitingLetIn && firstTime(lettingIn, m.member.id)) {
            after(cast.clock, 0, () => plum.letIn(id, m.member.id));
          }
        }
        continue;
      }
      const inviter = c.clipboard.owner?.deviceId;
      if (!isInvite(c) || inviter === undefined) continue;
      if (!firstTime(declining, entryOf(c))) continue;
      after(cast.clock, INVITE_ANSWER_MS, async () => {
        await plum.declineInvite(id);
        after(cast.clock, INVITE_BACK_MS, () => inviteBack(inviter));
      });
    }
  });
}

/**
 * Lychee asks to join the page's clipboard `id` with its code, after 4 s, as
 * a new device each time: the one that asked before goes.
 */
export function lycheeAsks(cast: Cast, page: Engine) {
  let current: Engine | undefined;
  return (id: string) => {
    after(cast.clock, LYCHEE_ASKS_MS, async () => {
      const c = page.getState().clipboards.find((x) => x.clipboard.id === id);
      if (c?.role !== 'owner' || c.clipboard.state !== Clipboard_State.OPEN) {
        return;
      }
      current?.stop();
      current = await cast.device(LYCHEE);
      await current.joinByCode(formatCode(c.clipboard.code));
    });
  };
}
