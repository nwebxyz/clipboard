/*
 * The web app's words the smoke tests look for, copied verbatim from where the
 * app defines them. When a message changes there, change it here: one constant,
 * not every test.
 */

/** apps/web/src/mock/index.ts: shown only by the in-tab demo. */
export const DEMO_LABEL = 'Demo · nothing leaves this tab';

/** apps/web/src/ui/messages.ts, BUSY_MESSAGE. */
export const BUSY = 'Too busy right now. Try again in a moment.';

/** apps/web/src/ui/cards/joinMessages.ts: a code whose clipboard has closed. */
export const CLIPBOARD_CLOSED =
  'This clipboard has closed. Ask for a new code.';

/** apps/web/src/ui/cards/joinMessages.ts: the owner rejected the request. */
export const rejectedBy = (owner: string) => `${owner} rejected your request`;

/** apps/web/src/ui/cards/member/MemberCard.tsx: the owner's tab went away. */
export const ownerLeft = (owner: string) => `${owner} has left.`;
