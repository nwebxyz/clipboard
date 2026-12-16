import { type Bytes, HOUR, MiB, type Milliseconds } from './units';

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
