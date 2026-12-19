import { Clipboard_State } from '@clipboard/proto-gen';
import { randomFruitName } from '@clipboard/protocol';
import { type DeviceStore, loadIdentity } from '../client/identity';
import type { Engine } from '../client/types';
import { codeScenarios } from './script/codes';
import { CAST_NAMES, type Cast, firstTime, watch } from './script/fakes';
import { lycheeAsks, startKiwi, startPlum } from './script/network';
import { startSamsDevices } from './script/sam';

/*
 * The mock's script: the fake devices and what they do as the page goes.
 *
 * | When                             | What happens                                          |
 * | -------------------------------- | ----------------------------------------------------- |
 * | Page opens, logged in            | In Sam's iPhone's clipboard by itself; Work MacBook's waits |
 * | A clipboard starts, logged in    | Sam's iPhone joins by itself; Home PC asks to be trusted |
 * | A clipboard starts, anonymous    | Lychee asks to join with the code after 4 s           |
 * | Kiwi is invited                  | Accepts after 2 s; once let in, downloads and replies |
 * | Plum is invited                  | Declines after 2 s, then invites the page             |
 * | ABC-000 to ABC-003, other codes  | Papaya's clipboards (script/codes.ts)                 |
 *
 * The parts: script/sam.ts (Sam's devices), script/network.ts (Kiwi, Plum,
 * Lychee), script/codes.ts (Papaya), on script/fakes.ts.
 */

export interface Script {
  /** Follows the page's engine from now on. Call once. */
  start(page: Engine): void;
}

/**
 * The page's name on a first visit: a fruit no fake device has. The script
 * makes the page's device, as an earlier visit would have, so the engine
 * doesn't check this name as one it drew (docs/devices.md, "A new device's
 * name"); it does at logout.
 */
function pageName(): string {
  for (;;) {
    const name = randomFruitName();
    if (!CAST_NAMES.includes(name)) {
      return name;
    }
  }
}

/**
 * Starts the fake devices that are there before the page: Sam's iPhone and
 * Work MacBook, Kiwi and Plum, and Papaya behind the codes. Call it before
 * the page's engine starts: it makes the page's device in `pageStore` on a
 * first visit, and when the page is Sam it trusts Sam's iPhone there, which
 * the engine then loads.
 */
export async function createScript(
  cast: Cast,
  o: { pageStore: DeviceStore; loggedIn: boolean },
): Promise<Script> {
  const identity = await loadIdentity(o.pageStore, pageName);
  const sam = await startSamsDevices(cast, { identity, isSam: o.loggedIn });
  await Promise.all([startKiwi(cast), startPlum(cast)]);
  cast.server.debug.onUnknownCode(codeScenarios(cast));

  return {
    start(page) {
      const lychee = lycheeAsks(cast, page);
      const started = new Set<string>();
      watch(page, (s) => {
        for (const c of s.clipboards) {
          const id = c.clipboard.id;
          const open = c.clipboard.state === Clipboard_State.OPEN;
          if (c.role !== 'owner' || !open || !firstTime(started, id)) {
            continue;
          }
          if (s.user === null) {
            lychee(id);
          } else {
            sam.homePcComesOnline();
          }
        }
      });
    },
  };
}
