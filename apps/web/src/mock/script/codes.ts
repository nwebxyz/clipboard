import {
  DeviceInfo_Client,
  DeviceInfo_Os,
  DeviceInfo_Type,
  Member_Status,
} from '@clipboard/proto-gen';
import { formatCode } from '@clipboard/protocol';
import type { Clock } from '../../client/clock.js';
import type { Engine } from '../../client/types.js';
import {
  after,
  type Cast,
  ELSEWHERE_IP,
  type FakeDevice,
  firstTime,
  until,
  watch,
} from './fakes.js';
import { holidayPhotos, report, secret } from './samples.js';

/*
 * The codes (the spec's "The mock" table). The mock server asks the script
 * about a valid code no clipboard has had (debug.onUnknownCode), and Papaya,
 * a new device each time, makes the clipboard behind it, once per code:
 *
 * - ABC-000: Papaya's clipboard, where a request stays pending.
 * - ABC-001: Papaya's clipboard, closed: "This clipboard has closed".
 * - ABC-002: Papaya's clipboard, full of its guests.
 * - ABC-003: nothing, so not found.
 * - Any other: Papaya's clipboard with a file, a secret and an upload in
 *   progress. Papaya lets a request in after 2 s.
 */

export const LET_IN_MS = 2000;

/** The longest a code's lookup waits for its scenario's guests. */
const GUESTS_WAIT_MS = 10_000;

/** Each part of Papaya's big upload takes this long, so it's on its way for a while. */
const CRAWL_PART_MS = 1500;

const PAPAYA: FakeDevice = {
  name: 'Papaya',
  info: {
    type: DeviceInfo_Type.DESKTOP,
    os: DeviceInfo_Os.MACOS,
    client: DeviceInfo_Client.SAFARI,
  },
  ip: ELSEWHERE_IP,
};

const GUEST_NAMES = ['Fig', 'Guava', 'Melon'];

const guest = (i: number): FakeDevice => ({
  name: GUEST_NAMES[i % GUEST_NAMES.length]!,
  info: {
    type: DeviceInfo_Type.DESKTOP,
    os: DeviceInfo_Os.LINUX,
    client: DeviceInfo_Client.FIREFOX,
  },
  ip: ELSEWHERE_IP,
});

/**
 * Approves every request to clipboard `id` once its check code shows, `ms`
 * later. Past its limit of unfinished attempts (requests that were cancelled,
 * say), it clicks Show check code first.
 */
function letsIn(cast: Cast, owner: Engine, id: string, ms: number) {
  const clicked = new Set<string>();
  const approved = new Set<string>();
  watch(owner, (s) => {
    const c = s.clipboards.find((x) => x.clipboard.id === id);
    for (const { member: m, needsClick, checkCode } of c?.members ?? []) {
      if (m.status !== Member_Status.PENDING) continue;
      if (needsClick && firstTime(clicked, m.id)) {
        after(cast.clock, 0, () => owner.showCheckCode(id, m.id));
      }
      if (checkCode && firstTime(approved, m.id)) {
        after(cast.clock, ms, () => owner.approve(id, m.id));
      }
    }
  });
}

/** Waits `ms` on `clock`; an abort ends the wait with its reason. */
function sleep(clock: Clock, ms: number, signal?: AbortSignal | null) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = clock.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clock.clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Papaya's network: the part uploads of every item after its first `fast`
 * go one at a time, each taking `ms`.
 */
function crawlingAfter(
  base: typeof fetch,
  clock: Clock,
  fast: number,
  ms: number,
): typeof fetch {
  const items: string[] = [];
  let line: Promise<void> = Promise.resolve();
  return (input, init) => {
    const req = input instanceof Request ? input : undefined;
    const method = init?.method ?? req?.method ?? 'GET';
    const url = new URL(req?.url ?? String(input));
    if (method !== 'PUT') return base(input, init);
    // The upload URL is …/<item>/<part>.
    const item = url.pathname.split('/')[1] ?? '';
    if (!items.includes(item)) items.push(item);
    if (items.indexOf(item) < fast) return base(input, init);
    const turn = line.then(() => sleep(clock, ms, init?.signal));
    line = turn.catch(() => undefined);
    return turn.then(() => base(input, init));
  };
}

/** Papaya's clipboard with no items, under `code`. */
async function papayaWith(
  cast: Cast,
  code: string,
  storageFetch?: typeof globalThis.fetch,
) {
  const papaya = await cast.device({
    ...PAPAYA,
    ...(storageFetch && { fetch: storageFetch }),
  });
  const id = await papaya.startClipboard([]);
  cast.server.debug.assignCode(id, code);
  return { papaya, id };
}

async function waiting(cast: Cast, code: string) {
  await papayaWith(cast, code);
}

async function closed(cast: Cast, code: string) {
  const { papaya, id } = await papayaWith(cast, code);
  await papaya.close(id);
  papaya.stop();
}

/** As many guests as the clipboard takes join it, by code, and Papaya lets them in. */
async function full(cast: Cast, code: string) {
  const { papaya, id } = await papayaWith(cast, code);
  const of = () =>
    papaya.getState().clipboards.find((c) => c.clipboard.id === id);
  const max = of()?.clipboard.maxDevices ?? 0;
  letsIn(cast, papaya, id, 0);
  const guests = await Promise.all(
    Array.from({ length: max }, (_, i) => cast.device(guest(i))),
  );
  await Promise.all(guests.map((g) => g.joinByCode(formatCode(code))));
  const allIn = until(papaya, () => {
    const joined = of()?.members.filter(
      (m) => m.member.status === Member_Status.JOINED,
    );
    return (joined?.length ?? 0) >= max;
  });
  // Never longer than that: the page's lookup waits for it.
  await Promise.race([allIn, sleep(cast.clock, GUESTS_WAIT_MS)]);
}

async function sharing(cast: Cast, code: string) {
  const fetch = crawlingAfter(
    cast.server.storageFetch,
    cast.clock,
    2,
    CRAWL_PART_MS,
  );
  const { papaya, id } = await papayaWith(cast, code, fetch);
  // Uploads go one after another, in this order: the big one is third.
  await papaya.addItems(id, [report(), secret(), holidayPhotos()]);
  letsIn(cast, papaya, id, LET_IN_MS);
}

const SCENARIOS: Record<string, (cast: Cast, code: string) => Promise<void>> = {
  ABC000: waiting,
  ABC001: closed,
  ABC002: full,
  ABC003: async () => {},
};

/** What the server asks about a code no clipboard has had: each code once. */
export function codeScenarios(cast: Cast): (code: string) => Promise<void> {
  const made = new Map<string, Promise<void>>();
  return (code) => {
    let scenario = made.get(code);
    if (scenario === undefined) {
      scenario = (SCENARIOS[code] ?? sharing)(cast, code);
      made.set(code, scenario);
      // A scenario that couldn't be made may be tried again.
      scenario.catch(() => made.delete(code));
    }
    return scenario;
  };
}
