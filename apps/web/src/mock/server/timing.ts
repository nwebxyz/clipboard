/*
 * The mock's timing constants, apart so that every server module can use
 * them without importing the stream.
 */

/** `PRESENCE_TTL` (docs/devices.md), the open-source default. */
export const PRESENCE_TTL_MS = 60_000;
/** A heartbeat goes out after this long with nothing else sent. */
export const HEARTBEAT_MS = PRESENCE_TTL_MS / 3;
