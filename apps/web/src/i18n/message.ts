import { t, type TextKey } from '.';

/**
 * A text to keep until it's shown, such as why an action failed. It's worded
 * when it's shown, so one already on the page follows a change of language.
 */
export interface Message {
  say(): string;
}

/** The text `key`, with `values` in its places. */
export const messageOf = (key: TextKey, values?: object): Message => ({
  say: () => t(key, { ...values }),
});
