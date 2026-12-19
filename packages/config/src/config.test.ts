import { describe, expect, test } from 'vitest';
import {
  CLIPBOARD_SWEEP_INTERVAL,
  STREAM_CLEANUP_WAIT,
  STREAM_EVENT_INTERVAL,
  CLIPBOARD_IDLE_TTL,
  CLIPBOARD_MAX_ITEMS,
  CLIPBOARD_MAX_LIFETIME,
  CLIPBOARD_MAX_PENDING,
  CLIPBOARD_MAX_UPLOADED_ITEMS,
  CALL_WAIT,
  CLOSING_SOON,
  COMPLETE_ITEM_RETRIES,
  CREATE_WAIT,
  DEVICE_NAME_MAX_LENGTH,
  DEVICE_NAME_MIN_LENGTH,
  DOWNLOAD_IN_MEMORY_MAX,
  GiB,
  HOUR,
  ITEM_DOWNLOAD_URL_TTL,
  ITEM_HEADER_MAX_SIZE,
  ITEM_MAX_PARTS,
  ITEM_MAX_SIZE,
  ITEM_PART_SIZE,
  ITEM_PART_SIZE_MAX,
  ITEM_PART_SIZE_MIN,
  ITEM_REBUILD_WAIT,
  ITEM_UPLOAD_URL_TTL,
  KiB,
  MiB,
  MINUTE,
  PART_RETRIES,
  PART_SIZE_ACCEPTED_MAX,
  PART_UPLOADS_AT_ONCE,
  PRESENCE_TTL,
  PROGRESS_INTERVAL,
  RECONNECT_BACKOFF,
  SECOND,
  SIGNATURE_MAX_SIZE,
  STREAM_OPEN_WAIT,
  SUGGESTED_HOSTED_MAX_DEVICES,
  SUGGESTED_HOSTED_TIER_LIMITS,
  UPLOAD_URL_MARGIN,
  UPLOAD_URLS_PER_CALL_MAX,
  UPLOADED_CHECK_SHOWN,
  WRAPPED_KEY_MAX_SIZE,
} from './index';

/*
 * Each value against the table or sentence of the doc it comes from. Sizes are
 * powers of 1024 (docs/items.md), so "10 MB" is 10 MiB.
 */

describe('units', () => {
  test('durations in milliseconds, sizes in powers of 1024 bytes', () => {
    expect([SECOND, MINUTE, HOUR]).toEqual([1000, 60_000, 3_600_000]);
    expect([KiB, MiB, GiB]).toEqual([1024, 1024 ** 2, 1024 ** 3]);
  });
});

describe('tiers (docs/configuration.md, suggested hosted values)', () => {
  test('max item size, devices per clipboard and clipboards at once', () => {
    expect(SUGGESTED_HOSTED_TIER_LIMITS).toEqual({
      anonymous: {
        maxItemSize: 10 * 1024 ** 2,
        clipboardMaxDevices: 3,
        maxClipboards: 1,
      },
      free: {
        maxItemSize: 100 * 1024 ** 2,
        clipboardMaxDevices: 10,
        maxClipboards: 10,
      },
      paid: {
        maxItemSize: 10 * 1024 ** 3,
        clipboardMaxDevices: 1000,
        maxClipboards: 100,
      },
    });
  });

  test('no tier is over the largest item', () => {
    for (const tier of Object.values(SUGGESTED_HOSTED_TIER_LIMITS)) {
      expect(tier.maxItemSize).toBeLessThanOrEqual(ITEM_MAX_SIZE);
    }
  });

  test('registered devices per account (docs/devices.md)', () => {
    expect(SUGGESTED_HOSTED_MAX_DEVICES).toEqual({ free: 10, paid: 100 });
  });
});

describe('clipboards (docs/configuration.md, docs/joining.md)', () => {
  test('idle TTL 10m, lifetime 24h, 20 waiting joins', () => {
    expect(CLIPBOARD_IDLE_TTL).toBe(10 * 60_000);
    expect(CLIPBOARD_MAX_LIFETIME).toBe(24 * 3_600_000);
    expect(CLIPBOARD_MAX_LIFETIME).toBeGreaterThanOrEqual(CLIPBOARD_IDLE_TTL);
    expect(CLIPBOARD_MAX_PENDING).toBe(20);
  });
});

describe('items (docs/items.md)', () => {
  test('the configuration table', () => {
    expect(CLIPBOARD_MAX_ITEMS).toBe(100);
    expect(CLIPBOARD_MAX_UPLOADED_ITEMS).toBe(300);
    expect(ITEM_HEADER_MAX_SIZE).toBe(8 * 1024);
    expect(ITEM_PART_SIZE).toBe(16 * 1024 ** 2);
    expect(ITEM_UPLOAD_URL_TTL).toBe(15 * 60_000);
    expect(ITEM_DOWNLOAD_URL_TTL).toBe(5 * 60_000);
  });

  test('parts of 5 to 16 MiB, items of at most 10 GB', () => {
    expect(ITEM_PART_SIZE_MIN).toBe(5 * 1024 ** 2);
    expect(ITEM_PART_SIZE_MAX).toBe(16 * 1024 ** 2);
    expect(ITEM_PART_SIZE).toBeGreaterThanOrEqual(ITEM_PART_SIZE_MIN);
    expect(ITEM_PART_SIZE).toBeLessThanOrEqual(ITEM_PART_SIZE_MAX);
    expect(ITEM_MAX_SIZE).toBe(10 * 1024 ** 3);
    // About 640 parts at most: well under S3's 10,000.
    expect(Math.ceil(ITEM_MAX_SIZE / ITEM_PART_SIZE_MAX)).toBe(640);
  });

  test('the most parts an item has: the largest item in the smallest parts', () => {
    expect(ITEM_MAX_PARTS).toBe(Math.ceil(ITEM_MAX_SIZE / ITEM_PART_SIZE_MIN));
    expect(ITEM_MAX_PARTS).toBe(2048);
    expect(Number.isInteger(ITEM_MAX_PARTS)).toBe(true);
    // Under the 10,000 parts S3 allows.
    expect(ITEM_MAX_PARTS).toBeLessThan(10_000);
  });
});

describe('contract bounds (packages/proto)', () => {
  test('at most 100 upload URLs per call; wrapped keys and signatures of at most 128 bytes', () => {
    expect(UPLOAD_URLS_PER_CALL_MAX).toBe(100);
    expect(WRAPPED_KEY_MAX_SIZE).toBe(128);
    expect(SIGNATURE_MAX_SIZE).toBe(128);
  });

  test('device names of 1 to 64 characters', () => {
    expect([DEVICE_NAME_MIN_LENGTH, DEVICE_NAME_MAX_LENGTH]).toEqual([1, 64]);
  });
});

describe('presence (docs/devices.md)', () => {
  test('PRESENCE_TTL is 1m', () => {
    expect(PRESENCE_TTL).toBe(60_000);
  });
});

describe("the browser's own values", () => {
  test('stream: back-off of 1, 2, 4, 8, 16, then 30 s; 10 s waits', () => {
    expect(RECONNECT_BACKOFF).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000]);
    expect(STREAM_OPEN_WAIT).toBe(10_000);
    expect(CREATE_WAIT).toBe(10_000);
    expect(ITEM_REBUILD_WAIT).toBe(10_000);
  });

  test('calls: a request/response call gets 30 s to answer', () => {
    expect(CALL_WAIT).toBe(30_000);
  });

  test('uploads: 4 parts at once of at most 16 MiB (about 64 MB), progress once a second', () => {
    expect(PART_UPLOADS_AT_ONCE).toBe(4);
    expect(PART_RETRIES).toBe(3);
    expect(COMPLETE_ITEM_RETRIES).toBe(3);
    expect(PART_SIZE_ACCEPTED_MAX).toBe(16 * 1024 ** 2);
    expect(PART_SIZE_ACCEPTED_MAX).toBe(ITEM_PART_SIZE_MAX);
    expect(PART_UPLOADS_AT_ONCE * PART_SIZE_ACCEPTED_MAX).toBe(64 * 1024 ** 2);
    expect(PROGRESS_INTERVAL).toBe(1000);
    expect(UPLOAD_URL_MARGIN).toBe(30_000);
    expect(UPLOAD_URL_MARGIN).toBeLessThan(ITEM_UPLOAD_URL_TTL);
  });

  test('downloads up to 100 MB in memory', () => {
    expect(DOWNLOAD_IN_MEMORY_MAX).toBe(100 * 1024 ** 2);
  });

  test('cards: "Closing soon" from 2 minutes left; the uploaded check shows for 2 s', () => {
    expect(CLOSING_SOON).toBe(2 * 60_000);
    expect(CLOSING_SOON).toBeLessThan(CLIPBOARD_IDLE_TTL);
    expect(UPLOADED_CHECK_SHOWN).toBe(2000);
  });
});

describe("the API's own values (packages/config/CLAUDE.md)", () => {
  test('a stream sends at most one presence event a second', () => {
    expect(STREAM_EVENT_INTERVAL).toBe(1000);
  });

  test('shutdown waits 5s for streams to clean up', () => {
    expect(STREAM_CLEANUP_WAIT).toBe(5000);
    expect(CLIPBOARD_SWEEP_INTERVAL).toBe(5000);
  });
});
