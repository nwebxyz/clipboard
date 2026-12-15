/*
 * Units. Every duration here is in milliseconds and every size in bytes. Sizes
 * are powers of 1024, as docs/items.md says: "10 MB" is 10 MiB.
 */

/** A duration, in milliseconds. */
export type Milliseconds = number;
/** A size, in bytes. */
export type Bytes = number;

export const SECOND: Milliseconds = 1000;
export const MINUTE: Milliseconds = 60 * SECOND;
export const HOUR: Milliseconds = 60 * MINUTE;

export const KiB: Bytes = 1024;
export const MiB: Bytes = 1024 * KiB;
export const GiB: Bytes = 1024 * MiB;
