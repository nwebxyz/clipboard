import {
  type Bytes,
  GiB,
  KiB,
  MiB,
  type Milliseconds,
  MINUTE,
} from './units.js';

/*
 * Items (docs/items.md, its configuration table and "Adding an item").
 * Open-source defaults and suggested hosted values agree.
 */

/** Items each uploader has in a clipboard at once. */
export const CLIPBOARD_MAX_ITEMS = 100;
/** Items each uploader ever creates in a clipboard, ended ones included. */
export const CLIPBOARD_MAX_UPLOADED_ITEMS = 300;
/** The encrypted header, at most. */
export const ITEM_HEADER_MAX_SIZE: Bytes = 8 * KiB;

/** Every upload part is this size except the last. */
export const ITEM_PART_SIZE: Bytes = 16 * MiB;
/** The smallest part S3 and GCS accept. */
export const ITEM_PART_SIZE_MIN: Bytes = 5 * MiB;
/**
 * The largest ITEM_PART_SIZE the API starts with: the web app holds up to four
 * parts in memory and refuses larger ones.
 */
export const ITEM_PART_SIZE_MAX: Bytes = 16 * MiB;

/**
 * The largest item: no tier's LIMIT_<TIER>_MAX_ITEM_SIZE may be larger. At
 * ITEM_PART_SIZE_MAX that's at most 640 parts, well under S3's 10,000.
 */
export const ITEM_MAX_SIZE: Bytes = 10 * GiB;

/** How long an upload URL is valid. */
export const ITEM_UPLOAD_URL_TTL: Milliseconds = 15 * MINUTE;
/** How long a download URL is valid (a download already under way may finish). */
export const ITEM_DOWNLOAD_URL_TTL: Milliseconds = 5 * MINUTE;
