import type { Client } from '@connectrpc/connect';
import { bytesEqual, decryptHeader } from '@clipboard/crypto';
import type { PublicItemService } from '@clipboard/proto-gen';
import type { ItemsView } from '../clipboardsView';
import type { Clock } from '../clock';
import type { StreamReady } from '../ready';
import { logViewer } from '../snapshot';
import type { DownloadDeps } from './download';
import type { ItemKeys } from './keys';
import type { Known } from './memory';
import { createDownloadReports } from './reports';

/*
 * Reading someone else's items: each is opened (its content key unwrapped,
 * its header decrypted) once the tab can, and a download (download.ts) that
 * got the whole item is logged here and told to the API (reports.ts), once per
 * item.
 */

type ItemClient = Client<typeof PublicItemService>;

export interface ReadingDeps {
  client: ItemClient;
  ready: StreamReady;
  clock: Clock;
  fetch: typeof fetch;
  view: ItemsView;
  keys: ItemKeys;
  /** Someone else's item opened here, with the keys this tab kept. */
  opened(clipboardId: string): void;
  /** Something about the clipboard's items changed: show it. */
  changed(clipboardId: string): void;
}

export interface Reading {
  /** Its content key and header, once it can have them. */
  open(k: Known): Promise<void>;
  /** What downloads and reveals run with. */
  downloads: DownloadDeps;
  /** A new snapshot of the clipboard: reports held back go again. */
  onSnapshot(clipboardId: string): void;
  /** The item left the tab. */
  forget(itemId: string): void;
}

export function createReading(deps: ReadingDeps): Reading {
  const { clock, view, keys, opened, changed } = deps;
  /** Items this tab has had whole: logged and reported. */
  const downloaded = new Set<string>();
  const reports = createDownloadReports(deps);

  async function open(k: Known) {
    const wrapped = k.item.wrappedKey;
    if (k.mine || k.ended || k.contentKey || !wrapped?.length) {
      return;
    }
    if (k.triedWrapped && bytesEqual(k.triedWrapped, wrapped)) {
      return;
    }
    k.triedWrapped = new Uint8Array(wrapped);
    const key = await keys.unwrap(k);
    if (key === undefined) {
      return;
    }
    try {
      const header = await decryptHeader(
        key,
        k.item.kind,
        k.item.encryptedHeader,
      );
      if (k.ended) {
        throw new Error('over');
      }
      k.contentKey = key;
      k.header = header;
    } catch {
      key.fill(0);
      return;
    }
    opened(k.clipboardId);
    changed(k.clipboardId);
  }

  const downloads: DownloadDeps = {
    client: deps.client,
    ready: deps.ready,
    clock: deps.clock,
    fetch: deps.fetch,
    changed: (k) => changed(k.clipboardId),
    started: (k) => reports.started(k),
    ended(k, completed) {
      const itemId = k.item.id;
      // Its uploader sees the first time only.
      if (downloaded.has(itemId)) {
        return;
      }
      reports.ended(k, completed);
      if (!completed) {
        return;
      }
      downloaded.add(itemId);
      const s = view.find(k.clipboardId);
      const viewer = s && logViewer(s.role, s.clipboard);
      if (viewer === undefined) {
        return;
      }
      view.appendLog(k.clipboardId, [
        {
          atMs: clock.now(),
          kind: 'downloaded',
          // Absent: the owner.
          ...(viewer.role === 'member' ? { memberId: viewer.memberId } : {}),
          itemId,
        },
      ]);
    },
  };

  return {
    open,
    downloads,
    onSnapshot: (clipboardId) => reports.retry(clipboardId),
    forget(itemId) {
      downloaded.delete(itemId);
      reports.forget(itemId);
    },
  };
}
