import { ITEM_PART_SIZE_MAX } from './items.js';
import { type Bytes, MiB, type Milliseconds, MINUTE, SECOND } from './units.js';

/*
 * The browser's own values: how the web app behaves, not limits the API sets.
 */

/**
 * The wait before a stream reconnect once an attempt has failed, by how many
 * attempts in a row have failed (a stream that stayed open at least one
 * heartbeat interval, PRESENCE_TTL / 3, is opened again at once; one that
 * ended sooner counts as a failed attempt), and before a dropped upload or
 * download call goes again, by how many drops in a row it has had (a
 * download try that received bytes starts them again); the last one repeats.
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
 * How long a request/response call waits for its answer. One that gets none
 * fails as a dropped connection does. Not for the stream, which has its own
 * watchdog, nor CompleteItem, whose check of a large item can take longer.
 */
export const CALL_WAIT: Milliseconds = 30 * SECOND;

/**
 * Part uploads at once, and how often a failed one is sent again: error
 * answers from storage or the API only (a dropped connection isn't counted).
 */
export const PART_UPLOADS_AT_ONCE = 4;
export const PART_RETRIES = 3;
/**
 * How often CompleteItem is sent again after an error answer it counts: an
 * unavailable answer (the API briefly away), or a REASON_UPLOAD_INCOMPLETE
 * whose missing_parts list is empty or names a part the item doesn't have.
 * A dropped connection isn't counted.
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

/** A clipboard card says "Closing soon" once it has this long left. */
export const CLOSING_SOON: Milliseconds = 2 * MINUTE;
/** An own upload that finished shows a check this long, then Delete. */
export const UPLOADED_CHECK_SHOWN: Milliseconds = 2 * SECOND;

/** A device name has this many characters (code points). */
export const DEVICE_NAME_MIN_LENGTH = 1;
export const DEVICE_NAME_MAX_LENGTH = 64;
