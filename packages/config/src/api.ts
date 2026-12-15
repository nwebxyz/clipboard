import { HOUR, type Milliseconds } from './units';

/*
 * The API's own fixed values: not env vars, and not limits a deployment
 * tunes.
 */

/** How long a browser may cache the API's CORS preflight answer. */
export const CORS_PREFLIGHT_MAX_AGE: Milliseconds = 2 * HOUR;
