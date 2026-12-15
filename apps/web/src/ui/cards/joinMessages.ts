import type { EngineState, JoinView } from '../../client/types.js';
import { clipboardLimitMessage, FULL_MESSAGE } from '../messages.js';
import type { JoinHow } from './cardKind.js';

/*
 * What a card says about a join that was refused or ended, in the words of
 * docs/joining.md ("Errors the client acts on") and apps/web/CLAUDE.md.
 * Endings the table doesn't name are worded as the activity log words them.
 */

export interface JoinContext {
  /** The owner device's name. */
  owner: string;
  how: JoinHow;
  /** For the clipboard limit's message. */
  state: Pick<EngineState, 'user' | 'limits'>;
}

export function joinMessage(
  error: JoinView['error'],
  { owner, how, state }: JoinContext,
): string {
  switch (error) {
    case 'closed':
      return 'This clipboard has closed. Ask for a new code.';
    case 'not-found':
      return 'No clipboard with this code';
    case 'full':
      return FULL_MESSAGE;
    case 'owner-inactive':
      return `Open clipboard.now on ${owner} so this device can join`;
    case 'other-tab':
      return 'Open in another tab';
    case 'too-many-requests':
      return 'Too many requests to join. Try again later.';
    case 'failed':
      return "Couldn't ask to join. Try again.";
    case 'clipboard-limit':
      return clipboardLimitMessage(state);
    case 'rejected':
      return `${owner} rejected your request`;
    case 'declined':
      return 'You declined the invite';
    case 'cancelled':
      return how === 'invite'
        ? 'The invite was cancelled'
        : 'Your request was cancelled';
    case undefined:
      return "You're not in this clipboard any more";
  }
}
