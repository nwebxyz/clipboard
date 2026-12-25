import { timestampMs } from '@bufbuild/protobuf/wkt';
import { Item_Kind, Item_State } from '@clipboard/proto-gen';
import { type ReactNode, useCallback, useRef, useState } from 'react';
import type { EngineState, ItemState } from '../../client/types';
import { useEngineState } from '../EngineContext';
import { formatSize, formatTime } from '../format';
import { Icon, type IconName } from '../icons';
import { BUSY_MESSAGE, tooLargeMessage } from '../messages';
import { type Downloads, namesOf } from './downloads';
import { useHideWhenFolded, useJustUploaded } from './itemRowHooks';
import { ReceivedActions } from './ReceivedActions';
import { useAction } from './useAction';

/*
 * One item on a card (docs/items.md): its icon or image preview, its name
 * or text preview, and what can be done with it. This tab's own show "You",
 * who has downloaded them, and one action that changes with the upload
 * (Cancel, a check icon for a moment, then Delete); what others sent has Download, Copy or Reveal. Names,
 * previews and secrets are decrypted in this tab and shown only here.
 */

export interface ItemRowProps {
  item: ItemState;
  /** In a member's row (`.ritems`): the smaller one. */
  compact?: boolean;
  /** The owner may delete what others sent. */
  canDelete?: boolean;
  /** Says when it was sent; by default in a member's row. */
  showTime?: boolean;
  /**
   * Who sends it, for an item from someone else still on its way: "Papaya
   * is still uploading (64%)" on a member's card.
   */
  uploader?: string;
  /** Who has downloaded it, or is about to: one of this tab's own. */
  downloads?: Downloads;
}

const ENDED = new Set([
  Item_State.CANCELLED,
  Item_State.FAILED,
  Item_State.DELETED,
]);

/** An item a card lists: not ended, unless it's an own upload that failed. */
export function isListed(i: ItemState): boolean {
  return !ENDED.has(i.item.state) || (i.mine && i.upload?.failed !== undefined);
}

const ICONS: Record<Item_Kind, IconName> = {
  [Item_Kind.UNKNOWN]: 'file',
  [Item_Kind.FILE]: 'file',
  [Item_Kind.IMAGE]: 'image',
  [Item_Kind.TEXT]: 'text',
  [Item_Kind.SECRET]: 'secret',
};

const KIND_NAMES: Record<Item_Kind, string> = {
  [Item_Kind.UNKNOWN]: 'Item',
  [Item_Kind.FILE]: 'File',
  [Item_Kind.IMAGE]: 'Image',
  [Item_Kind.TEXT]: 'Text',
  [Item_Kind.SECRET]: 'Secret',
};

/** Its name: the file name, the text's preview in quotes, or what it is. */
export function itemName({ item, header }: ItemState): string {
  if (item.kind === Item_Kind.SECRET) {
    return 'Secret';
  }
  if (item.kind === Item_Kind.TEXT && header?.textPreview !== undefined) {
    const cut = [...header.textPreview].length < (header.textLength ?? 0);
    return `"${header.textPreview}${cut ? '…' : ''}"`;
  }
  return header?.fileName ?? KIND_NAMES[item.kind];
}

const percent = (done: number, total: number) =>
  total > 0 ? Math.floor((done / total) * 100) : 0;

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary);
}

type Failed = NonNullable<ItemState['upload']>['failed'];

/** Why an own upload failed, in words (docs/items.md, "Errors the client acts on"). */
function uploadFailure(
  failed: Failed,
  size: bigint,
  s: Pick<EngineState, 'limits' | 'user' | 'loginAvailable'>,
): string {
  switch (failed) {
    case 'changed':
      return 'This file changed while it was sending. Send it again.';
    case 'busy':
      return BUSY_MESSAGE;
    case 'item-limit':
      return "You've added as many items as this clipboard allows.";
    case 'too-large':
      return tooLargeMessage(s, size);
    case 'owner-gone':
      return "This wasn't sent: the owner has left.";
    default:
      return "Couldn't send this. Send it again.";
  }
}

/**
 * Its info line: size or length, then progress, the time or "uploaded", which
 * gives way to who downloaded it (`downloads`).
 */
function infoOf(
  i: ItemState,
  showTime: boolean,
  uploader?: string,
  downloads?: Downloads,
): string {
  const { item, header } = i;
  let what: string;
  if (item.kind === Item_Kind.SECRET) {
    what = i.mine
      ? 'Hidden · never previewed'
      : 'Hidden · copy it without showing it';
  } else if (item.kind === Item_Kind.TEXT) {
    what = `Text · ${header?.textLength ?? 0} characters`;
  } else {
    what = formatSize(header?.contentSize ?? item.size);
  }
  const progress = progressOf(i);
  if (i.upload?.failed !== undefined) {
    return what;
  }
  if (progress !== undefined) {
    return uploader === undefined || i.mine
      ? `${what} · uploading ${progress}%`
      : `${what} · ${uploader} is still uploading (${progress}%)`;
  }
  if (i.download !== undefined) {
    const { received, total } = i.download;
    return `${what} · downloading ${percent(received, total)}%`;
  }
  if (showTime && item.readyAt !== undefined) {
    return `${what} · ${formatTime(timestampMs(item.readyAt))}`;
  }
  const isFile = item.kind === Item_Kind.FILE || item.kind === Item_Kind.IMAGE;
  if (
    i.mine &&
    isFile &&
    item.state === Item_State.READY &&
    downloads === undefined
  ) {
    return `${what} · uploaded`;
  }
  return what;
}

/** How far its upload got, while it uploads. */
function progressOf(i: ItemState): number | undefined {
  if (i.item.state !== Item_State.UPLOADING || i.upload?.failed) {
    return undefined;
  }
  if (i.upload !== undefined) {
    return percent(i.upload.sent, i.upload.total);
  }
  return percent(Number(i.item.uploadedSize), Number(i.item.size));
}

/** " · ✓ Downloaded by Kiwi · Plum is downloading", after its info line. */
function DownloadedBy({ done, running }: Downloads) {
  return (
    <>
      {done.length > 0 && (
        <>
          {' · '}
          <span className="downloaded">
            <Icon name="check" size={13} strokeWidth={2.6} />
            Downloaded by {namesOf(done)}
          </span>
        </>
      )}
      {running.length > 0 &&
        ` · ${namesOf(running)} ${running.length === 1 ? 'is' : 'are'} downloading`}
    </>
  );
}

export function ItemRow({
  item: i,
  compact = false,
  canDelete = false,
  showTime = compact,
  uploader,
  downloads,
}: ItemRowProps) {
  const failed = i.upload?.failed;
  const failure = useEngineState((s) =>
    failed === undefined ? null : uploadFailure(failed, i.item.size, s),
  );
  const justUploaded = useJustUploaded(i.item.state);
  const action = useAction();
  const [revealed, setRevealed] = useState<string | null>(null);
  const row = useRef<HTMLLIElement>(null);
  const hide = useCallback(() => setRevealed(null), []);
  useHideWhenFolded(row, revealed, hide);
  const preview = i.header?.imagePreview;
  const progress = progressOf(i);
  const ready = i.item.state === Item_State.READY;

  const remove = () =>
    action.run(
      (engine) => engine.deleteItem(i.item.id),
      "Couldn't delete this. Try again.",
    );
  const deleteButton = (
    <button
      type="button"
      className="del"
      title="Delete"
      aria-label="Delete"
      disabled={action.busy}
      onClick={remove}
    >
      <Icon name="trash" size={16} />
    </button>
  );

  let own: ReactNode = null;
  if (i.mine && failed === undefined) {
    if (progress !== undefined) {
      own = (
        <button
          type="button"
          className="btn btn-text btn-sm"
          disabled={action.busy}
          onClick={() =>
            action.run(
              (engine) => engine.cancelItem(i.item.id),
              "Couldn't cancel this. Try again.",
            )
          }
        >
          Cancel
        </button>
      );
    } else if (justUploaded) {
      own = (
        <span className="ok" role="img" aria-label="Uploaded">
          <Icon name="check" size={18} strokeWidth={2.4} />
        </span>
      );
    } else if (ready) {
      own = deleteButton;
    }
  }

  return (
    <li ref={row} className={compact ? undefined : 'item'}>
      <span className="ki" style={preview ? { overflow: 'hidden' } : undefined}>
        {preview !== undefined && preview.length > 0 ? (
          <img
            alt=""
            src={`data:image/jpeg;base64,${base64(preview)}`}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        ) : (
          <Icon name={ICONS[i.item.kind]} size={compact ? 16 : 18} />
        )}
      </span>
      <div className="meta">
        <div className="name">{itemName(i)}</div>
        <div className="info">
          {revealed === null ? (
            <>
              {infoOf(i, showTime, uploader, downloads)}
              {downloads && <DownloadedBy {...downloads} />}
            </>
          ) : (
            <code>{revealed}</code>
          )}
        </div>
        {progress !== undefined && (
          <div className="bar">
            <i style={{ width: `${progress}%` }} />
          </div>
        )}
        {(failure ?? action.error) !== null && (
          <div className="info" role="alert" style={{ color: 'var(--warn)' }}>
            {failure ?? action.error}
          </div>
        )}
      </div>
      {i.mine ? (
        <>
          <span className="from me">You</span>
          {own}
        </>
      ) : (
        <ReceivedActions
          i={i}
          canDelete={canDelete}
          action={action}
          revealed={revealed}
          setRevealed={setRevealed}
          deleteButton={deleteButton}
        />
      )}
    </li>
  );
}
