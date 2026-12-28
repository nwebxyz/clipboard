import { Clipboard_State, Member_Status } from '@clipboard/proto-gen';
import type { ClipboardState } from '../client/types';
import { t } from '../i18n';
import { needsAnswer } from './cards/owner/needsAnswer';
import { deviceName } from './deviceInfo';
import { useEngineState } from './EngineContext';

/*
 * The browser tab's title: the page's own, or, while a device waits for this
 * one's user, who: "(1) Kiwi asks to join · clipboard.now". Someone who went
 * to another tab after sending the code sees it there. It goes back once
 * nobody waits.
 */

/** Who waits for this device's user, or undefined when nobody does. */
export function waitingTitle(
  clipboards: readonly ClipboardState[],
): string | undefined {
  const waiting = clipboards
    // A closed one stays while a download from it runs, with who asked.
    .filter(
      (c) => c.role === 'owner' && c.clipboard.state !== Clipboard_State.CLOSED,
    )
    .flatMap((c) => c.members.filter(needsAnswer));
  const [first] = waiting;
  if (first === undefined) {
    return undefined;
  }
  if (waiting.length > 1) {
    return t('meta.waiting', { count: waiting.length });
  }
  const name = deviceName(first.member.info);
  return first.member.status === Member_Status.JOINED
    ? t('meta.acceptedInvite', { name })
    : t('meta.asksToJoin', { name });
}

/** `waitingTitle` of this tab's clipboards. `usePageMeta` puts it in place. */
export function useWaitingTitle(): string | undefined {
  return useEngineState((s) => waitingTitle(s.clipboards));
}
