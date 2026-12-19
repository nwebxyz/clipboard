import { Item_Kind, Item_State } from '@clipboard/proto-gen';
import type { ReactNode } from 'react';
import type { ItemState } from '../../client/types';
import {
  chooseSink,
  isCancelled,
  saveBlob,
  TooBigToDownloadError,
} from '../../platform/saveFile';
import { writeSystemClipboard } from '../../platform/systemClipboard';
import { failureMessage } from '../messages';
import type { Action } from './useAction';

/*
 * What can be done with an item someone else sent, once it's uploaded:
 * Download a file or image, Copy a text, Reveal or Copy a secret (copied
 * without showing it), and Delete for the owner. A download too big for
 * memory opens the save picker first, inside the click.
 */

export interface ReceivedActionsProps {
  i: ItemState;
  canDelete: boolean;
  /** The row's one action at a time, and what went wrong with it. */
  action: Action;
  /** The secret while it's shown, else null. */
  revealed: string | null;
  setRevealed(secret: string | null): void;
  /** The trash icon (DeleteButton). */
  deleteButton: ReactNode;
}

const COPY_FAILED = "Couldn't copy this. Try again.";

function explainDownload(err: unknown): string | null {
  if (isCancelled(err)) {
    return null;
  }
  if (err instanceof TooBigToDownloadError) {
    return err.message;
  }
  return failureMessage(err, "Couldn't download this. Try again.");
}

export function ReceivedActions({
  i,
  canDelete,
  action,
  revealed,
  setRevealed,
  deleteButton,
}: ReceivedActionsProps) {
  if (i.item.state !== Item_State.READY) {
    return null;
  }
  const id = i.item.id;
  const waiting = action.busy || !i.readable;

  const download = () =>
    action.run(async (engine) => {
      const name = i.header?.fileName ?? 'download';
      // First: the picker needs the click.
      const sink = await chooseSink(i.header?.contentSize ?? i.item.size, name);
      const blob = await engine.download(id, sink);
      if (blob) {
        saveBlob(blob, name);
      }
    }, explainDownload);

  const copyText = () =>
    action.run(async (engine) => {
      const blob = await engine.download(id, { kind: 'memory' });
      if (blob) {
        await writeSystemClipboard(await blob.text());
      }
    }, COPY_FAILED);

  const copySecret = () =>
    action.run(
      async (engine) => writeSystemClipboard(await engine.revealSecret(id)),
      COPY_FAILED,
    );

  const reveal = () =>
    action.run(
      async (engine) => setRevealed(await engine.revealSecret(id)),
      "Couldn't reveal this. Try again.",
    );

  let buttons: ReactNode;
  if (i.item.kind === Item_Kind.SECRET) {
    buttons = (
      <span style={{ display: 'flex', gap: 6 }}>
        {revealed === null ? (
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={waiting}
            onClick={reveal}
          >
            Reveal
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() => setRevealed(null)}
          >
            Hide
          </button>
        )}
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={waiting}
          onClick={copySecret}
        >
          Copy
        </button>
      </span>
    );
  } else if (i.item.kind === Item_Kind.TEXT) {
    buttons = (
      <button
        type="button"
        className="btn btn-outline btn-sm"
        disabled={waiting}
        onClick={copyText}
      >
        Copy
      </button>
    );
  } else {
    buttons = (
      <button
        type="button"
        className="btn btn-primary btn-sm"
        disabled={waiting || i.download !== undefined}
        onClick={download}
      >
        Download
      </button>
    );
  }
  return (
    <>
      {buttons}
      {canDelete && deleteButton}
    </>
  );
}
