import type { EngineState, JoinView } from '../../client/types';
import { t } from '../../i18n';
import { clipboardLimitMessage, FULL_MESSAGE } from '../messages';
import type { JoinHow } from './cardKind';

/*
 * What a card says about a join that was refused or ended, in the words of
 * docs/joining.md ("Errors the client acts on") and apps/web/CLAUDE.md.
 * Endings the table doesn't name are worded as the activity log words them.
 */

export interface JoinContext {
  /** The owner device's name. */
  owner: string;
  how: JoinHow;
  /** The owner has left the clipboard, which cancels every request in it. */
  ownerGone?: boolean;
  /** For the clipboard limit's message. */
  state: Pick<EngineState, 'user' | 'limits'>;
}

export function joinMessage(
  error: JoinView['error'],
  { owner, how, ownerGone = false, state }: JoinContext,
): string {
  switch (error) {
    case 'closed':
      return t('joinEnded.closed');
    case 'not-let-in':
      // An invited device can't tell whether it was let in (notices.ts).
      return how === 'invite'
        ? t('joinEnded.closedInvite')
        : t('joinEnded.closedBeforeLetIn', { owner });
    case 'not-found':
      return t('joinEnded.notFound');
    case 'full':
      return FULL_MESSAGE.say();
    case 'owner-inactive':
      return t('joinEnded.ownerInactive', { owner });
    case 'other-tab':
      return t('card.openInAnotherTab');
    case 'too-many-requests':
      return t('joinEnded.tooManyRequests');
    case 'failed':
      return t('failed.askToJoin');
    case 'clipboard-limit':
      return clipboardLimitMessage(state).say();
    case 'rejected':
      return t('joinEnded.rejected', { owner });
    case 'declined':
      return t('joinEnded.declined');
    case 'cancelled':
      if (how === 'invite') {
        return t('joinEnded.inviteCancelled');
      }
      return ownerGone
        ? t('joinEnded.ownerLeft', { owner })
        : t('joinEnded.cancelled');
    case undefined:
      return t('joinEnded.notIn');
  }
}
