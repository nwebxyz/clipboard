import type { Client } from '@connectrpc/connect';
import type { PublicItemService } from '@clipboard/proto-gen';
import type { Clock } from '../clock';
import { isRateLimited } from '../rateLimit';
import type { StreamReady } from '../ready';
import { rideOut } from './drops';
import type { Known } from './memory';

/*
 * Telling the API how this tab's downloads ended (EndDownload, docs/items.md,
 * "Downloading"), so the uploader sees "Downloaded by Kiwi", and never a
 * download that stopped still running. The bytes come straight from storage:
 * only this tab knows.
 *
 * A report rides out dropped connections (drops.ts). One the API rate limits
 * waits for the clipboard's next snapshot, as the tab's other background
 * steps do; any other answer ends it. An item that ended here, or whose
 * clipboard the tab left, needs none: nobody sees it any more.
 */

interface Report {
  readonly k: Known;
  readonly completed: boolean;
  sending: boolean;
}

export interface DownloadReports {
  /** A download is starting: one that stopped before needn't be reported. */
  started(k: Known): void;
  ended(k: Known, completed: boolean): void;
  /** A new snapshot: the clipboard's reports that were rate limited go again. */
  retry(clipboardId: string): void;
  /** The item left the tab. */
  forget(itemId: string): void;
}

export function createDownloadReports(deps: {
  client: Client<typeof PublicItemService>;
  ready: StreamReady;
  clock: Clock;
}): DownloadReports {
  /** By item ID: the latest is the one that counts. */
  const reports = new Map<string, Report>();

  async function send(r: Report) {
    const itemId = r.k.item.id;
    const latest = () => reports.get(itemId) === r;
    r.sending = true;
    try {
      await rideOut(deps, r.k.life.signal, async (streamId) => {
        if (latest()) {
          const { completed } = r;
          await deps.client.endDownload({ itemId, streamId, completed });
        }
      });
    } catch (err) {
      if (isRateLimited(err)) {
        r.sending = false;
        return;
      }
    }
    if (latest()) {
      reports.delete(itemId);
    }
  }

  return {
    started(k) {
      if (reports.get(k.item.id)?.completed === false) {
        reports.delete(k.item.id);
      }
    },

    ended(k, completed) {
      if (k.ended) {
        return;
      }
      const r: Report = { k, completed, sending: false };
      reports.set(k.item.id, r);
      void send(r);
    },

    retry(clipboardId) {
      for (const r of reports.values()) {
        if (r.k.clipboardId === clipboardId && !r.sending) {
          void send(r);
        }
      }
    },

    forget: (itemId) => void reports.delete(itemId),
  };
}
