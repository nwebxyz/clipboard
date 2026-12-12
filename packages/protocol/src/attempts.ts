/*
 * How many join attempts a tab starts or answers without a click. A dishonest server could otherwise
 * start attempts, see whether the confirmation codes would match, and drop them, until one does. See
 * "What each tab checks itself" in docs/joining.md.
 */

/** An owner tab answers by itself while fewer than this many answered entries in a clipboard are undecided. */
export const OWNER_AUTO_ANSWER_LIMIT = 3;

/** A joining tab takes part in fewer than this many undecided attempts without a click, across all clipboards. */
export const JOINER_AUTO_ATTEMPT_LIMIT = 1;

/** One attempt, as its own tab sees it. */
export interface Attempt {
  /**
   * The tab's own user acted on it: approved, rejected or let it in (owner), or accepted, declined,
   * cancelled or trusted (joiner). An end the API reports isn't a decision.
   */
  decidedByUser: boolean;
  /** Checked by the device signatures of a trusted own device, not by the confirmation code. */
  checkedBySignature: boolean;
}

/** Whether the attempt still counts toward the limits: the user hasn't decided it and no signature checked it. */
function isUndecided(attempt: Attempt): boolean {
  return !attempt.decidedByUser && !attempt.checkedBySignature;
}

function countUndecided(attempts: readonly Attempt[]): number {
  return attempts.filter(isUndecided).length;
}

/**
 * Whether an owner tab may answer the next request in a clipboard without a click.
 * `answeredInClipboard` is every entry this tab has answered in that one clipboard. Past the limit,
 * the request shows _Show check code_ and is answered on that click.
 */
export function ownerMayAutoAnswer(
  answeredInClipboard: readonly Attempt[],
): boolean {
  return countUndecided(answeredInClipboard) < OWNER_AUTO_ANSWER_LIMIT;
}

/**
 * Whether a joining tab may start an attempt without a click. `attemptsInTab` is every attempt this tab
 * has taken part in, across all clipboards, because the API names the clipboards and could make up new
 * ones. A code, link or QR join always starts with a click and doesn't ask this.
 */
export function joinerMayAutoStart(attemptsInTab: readonly Attempt[]): boolean {
  return countUndecided(attemptsInTab) < JOINER_AUTO_ATTEMPT_LIMIT;
}
