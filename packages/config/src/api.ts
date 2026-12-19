import { type Bytes, HOUR, MiB, type Milliseconds, SECOND } from './units';

/*
 * The API's own fixed values: not env vars, and not limits a deployment
 * tunes.
 */

/**
 * The largest request body the API reads, after decompression. Every request
 * is far smaller: the biggest is an item's encrypted header (8 KiB by
 * default) plus a 128-byte wrapped key per reader.
 */
export const REQUEST_MAX_SIZE: Bytes = MiB;

/** How long a browser may cache the API's CORS preflight answer. */
export const CORS_PREFLIGHT_MAX_AGE: Milliseconds = 2 * HOUR;

/**
 * A stream sends at most one presence event, one event per clipboard and one
 * per item in this time, merging what changed in between.
 */
export const STREAM_EVENT_INTERVAL: Milliseconds = SECOND;

/** At shutdown, how long the API waits for open streams to clean up. */
export const STREAM_CLEANUP_WAIT: Milliseconds = 5 * SECOND;

/**
 * How often each API instance's close sweep closes the clipboards that are
 * due (docs/clipboards.md, "When a clipboard closes"), and ends the invites
 * whose device went offline.
 */
export const CLIPBOARD_SWEEP_INTERVAL: Milliseconds = 5 * SECOND;
