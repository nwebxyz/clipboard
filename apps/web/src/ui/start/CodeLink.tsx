import { codeFromLink } from '@clipboard/protocol';
import { useEffect } from 'react';
import { useJoinWithCode } from './Receive';

/**
 * A `/#CODE` link: the home page with the code in the fragment
 * (docs/transfer-protocol.md, "Joining with the code, link or QR"). On load,
 * and on `hashchange` in a tab that's already open, the code fills in
 * Receive and joins exactly like typing it, through the one-clipboard pop-up.
 *
 * The fragment goes once read (the query stays), so a reload doesn't ask
 * again, and the same link opened again in this tab does. A fragment that
 * isn't a code, such as a page anchor, is left alone.
 */
export function CodeLink(): null {
  const joinWithCode = useJoinWithCode();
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
  return null;
}
