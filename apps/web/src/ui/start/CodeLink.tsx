import { codeFromLink, formatCode } from '@clipboard/protocol';
import { useEffect } from 'react';
import { useEngineState } from '../EngineContext';
import { useReceive } from './Receive';

/**
 * A `/#CODE` link: the home page with the code in the fragment
 * (docs/transfer-protocol.md, "Joining with the code, link or QR"). On load,
 * and on `hashchange` in a tab that's already open, the code fills in
 * Receive and joins exactly like typing it, through the one-clipboard pop-up.
 *
 * The fragment goes once read (the query stays), so a reload doesn't ask
 * again, and the same link opened again in this tab does. A fragment that
 * isn't a code, such as a page anchor, is left alone.
 *
 * Once it joined, the page goes to the clipboard's card, whose element ID is
 * the code. The browser can't do that by itself: the card comes only with the
 * join. It goes there once, after the start area has given way to its two
 * buttons, or the card would move up from under the person.
 */
export function CodeLink(): null {
  const { joinWithCode, arriving, arrived } = useReceive();
  const hasCard = useEngineState((s) =>
    s.clipboards.some((c) => c.clipboard.code === arriving),
  );
  useEffect(() => {
    function open() {
      const { hash, pathname, search } = window.location;
      const code = codeFromLink(hash);
      if (code === null) {
        return;
      }
      window.history.replaceState(window.history.state, '', pathname + search);
      joinWithCode(code);
    }
    open();
    window.addEventListener('hashchange', open);
    return () => window.removeEventListener('hashchange', open);
  }, [joinWithCode]);
  useEffect(() => {
    if (arriving === null || !hasCard) {
      return;
    }
    document.getElementById(formatCode(arriving))?.scrollIntoView();
    arrived();
  }, [arriving, hasCard, arrived]);
  return null;
}
