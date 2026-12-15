import { ConnectError, type Interceptor } from '@connectrpc/connect';

/*
 * Every item call's error answer, shown to the items before the caller sees
 * it (docs/items.md, "Errors the client acts on"): whatever made the call
 * (an action, an upload, a download, a key), a clipboard that has closed
 * (REASON_CLOSED) goes at once, and a bare not_found has the tab reopen the
 * stream the call named, which drops what it shows gone (items.ts,
 * `answered`).
 */

/** The call an error answered: what its request named. */
export interface ItemCall {
  method: string;
  clipboardId: string | undefined;
  itemId: string | undefined;
  streamId: string | undefined;
}

/** The outermost interceptor of the item client's transport. */
export function itemAnswers(
  answered: (call: ItemCall, err: ConnectError) => void,
): Interceptor {
  return (next) => async (req) => {
    try {
      return await next(req);
    } catch (err) {
      // The item service has no streaming calls.
      if (!req.stream) {
        const m = req.message as {
          clipboardId?: string;
          itemId?: string;
          streamId?: string;
        };
        answered(
          {
            method: req.method.name,
            clipboardId: m.clipboardId || undefined,
            itemId: m.itemId || undefined,
            streamId: m.streamId || undefined,
          },
          ConnectError.from(err),
        );
      }
      throw err;
    }
  };
}
