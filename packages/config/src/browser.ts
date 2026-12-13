import { ITEM_PART_SIZE_MAX } from './items.js';
import { type Bytes, MiB, type Milliseconds, SECOND } from './units.js';

/*
 * The browser's own values: how the web app behaves, not limits the API sets.
 */

/**
 * The wait before each stream reconnect, by how many attempts in a row have
 * failed, and before a dropped upload or download call goes again, by how
 * many drops in a row it has had; the last one repeats.
 */
export const RECONNECT_BACKOFF: readonly Milliseconds[] = [
  1 * SECOND,
  2 * SECOND,
  4 * SECOND,
  8 * SECOND,
  16 * SECOND,
  30 * SECOND,
];

/** How long a call that names the stream waits for it to open. */
export const STREAM_OPEN_WAIT: Milliseconds = 10 * SECOND;
/** How long a reconnect waits for CreateClipboard calls still on their way. */
export const CREATE_WAIT: Milliseconds = 10 * SECOND;
/** After a reconnect, items the stream hasn't sent again by then are gone. */
export const ITEM_REBUILD_WAIT: Milliseconds = 10 * SECOND;

/**
 * Part uploads at once, and how often a failed one is sent again: error
 * answers from storage or the API only (a dropped connection isn't counted).
 */
export const PART_UPLOADS_AT_ONCE = 4;
export const PART_RETRIES = 3;
/**
 * How often CompleteItem is sent again while the API is briefly away: its
 * unavailable answers only (a dropped connection isn't counted).
 */
export const COMPLETE_ITEM_RETRIES = 3;
/**
 * The largest part the web app accepts in a CreateItem answer: four parts in
 * flight then hold about 64 MB, and a server can't make it allocate more.
 */
export const PART_SIZE_ACCEPTED_MAX: Bytes = ITEM_PART_SIZE_MAX;
/** Upload progress goes to the API at most this often (docs/items.md). */
export const PROGRESS_INTERVAL: Milliseconds = SECOND;
/** An upload URL this close to its expiry is signed again first. */
export const UPLOAD_URL_MARGIN: Milliseconds = 30 * SECOND;

/** The largest download kept in memory; a larger one streams to disk. */
export const DOWNLOAD_IN_MEMORY_MAX: Bytes = 100 * MiB;

/** A device name has this many characters (code points). */
export const DEVICE_NAME_MIN_LENGTH = 1;
export const DEVICE_NAME_MAX_LENGTH = 64;
