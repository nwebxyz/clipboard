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

/*
 * Reading someone else's items: each is opened (its content key unwrapped,
 * its header decrypted) once the tab can, and downloads (download.ts) log a
 * member's own download once per item.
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
  /** The item left the tab. */
  forget(itemId: string): void;
}

export function createReading(deps: ReadingDeps): Reading {
  const { clock, view, keys, opened, changed } = deps;
  /** Items this member tab logged its own download of. */
  const downloaded = new Set<string>();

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
    started(k) {
      const s = view.find(k.clipboardId);
      if (s?.role !== 'member' || downloaded.has(k.item.id)) {
        return;
      }
      const viewer = logViewer('member', s.clipboard);
      if (viewer?.role !== 'member') {
        return;
      }
      downloaded.add(k.item.id);
      view.appendLog(k.clipboardId, [
        {
          atMs: clock.now(),
          kind: 'downloaded',
          memberId: viewer.memberId,
          itemId: k.item.id,
        },
      ]);
    },
  };

  return {
    open,
    downloads,
    forget: (itemId) => void downloaded.delete(itemId),
  };
}
