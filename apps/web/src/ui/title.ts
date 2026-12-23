import { Member_Status } from '@clipboard/proto-gen';
import { useEffect, useState } from 'react';
import type { ClipboardState } from '../client/types';
import { needsAnswer } from './cards/owner/needsAnswer';
import { deviceName } from './deviceInfo';
import { useEngineState } from './EngineContext';
import type { Page } from './page';

/*
 * The browser tab's title: the page's own, or, while a device waits for this
 * one's user, who: "(1) Kiwi asks to join · clipboard.now". Someone who went
 * to another tab after sending the code sees it there. It goes back once
 * nobody waits.
 */

const SITE = 'clipboard.now';
const CONTACT = `Contact · ${SITE}`;

/** Who waits for this device's user, or undefined when nobody does. */
export function waitingTitle(
  clipboards: readonly ClipboardState[],
): string | undefined {
  const waiting = clipboards
    .filter((c) => c.role === 'owner')
    .flatMap((c) => c.members.filter(needsAnswer));
  const [first] = waiting;
  if (first === undefined) {
    return undefined;
  }
  if (waiting.length > 1) {
    return `(${waiting.length}) ${waiting.length} devices are waiting for you · ${SITE}`;
  }
  const does =
    first.member.status === Member_Status.JOINED
      ? 'accepted your invite'
      : 'asks to join';
  return `(1) ${deviceName(first.member.info)} ${does} · ${SITE}`;
}

/** Keeps the browser tab's title. The home page's is the one it loaded with. */
export function useTitle(page: Page): void {
  const [home] = useState(() => document.title);
  const waiting = useEngineState((s) => waitingTitle(s.clipboards));
  const title = waiting ?? (page === 'contact' ? CONTACT : home);
  useEffect(() => {
    document.title = title;
    return () => {
      document.title = home;
    };
  }, [title, home]);
}
