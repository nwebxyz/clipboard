import { HOUR, type Milliseconds, MINUTE } from './units.js';

/*
 * Clipboard timing (docs/configuration.md) and waiting joins
 * (docs/joining.md). Open-source defaults and suggested hosted values agree.
 */

/** A clipboard closes this long after its last activity, or an extension. */
export const CLIPBOARD_IDLE_TTL: Milliseconds = 10 * MINUTE;
/** A clipboard closes this long after it opened, even if it's busy. */
export const CLIPBOARD_MAX_LIFETIME: Milliseconds = 24 * HOUR;
/** Waiting (and recently ended) join entries a clipboard can hold. */
export const CLIPBOARD_MAX_PENDING = 20;
