import { create } from '@bufbuild/protobuf';
import { durationFromMs } from '@bufbuild/protobuf/wkt';
import { PRESENCE_TTL } from '@clipboard/config';
import { Event_LimitsSchema } from '@clipboard/proto-gen';
import { describe, expect, test } from 'vitest';
import { presenceTtlMs } from './presenceTtl.js';

const MINUTE = 60_000;

describe('the presence TTL', () => {
  test("is the default before the first Limits, and when Limits doesn't carry one", () => {
    expect(presenceTtlMs(null)).toBe(PRESENCE_TTL);
    expect(presenceTtlMs(create(Event_LimitsSchema))).toBe(PRESENCE_TTL);
  });

  test('is the one Limits carries', () => {
    const limits = create(Event_LimitsSchema, {
      presenceTtl: durationFromMs(3 * MINUTE),
    });
    expect(presenceTtlMs(limits)).toBe(3 * MINUTE);
  });

  test('a zero or negative one is no presence TTL: the default', () => {
    for (const ms of [0, -MINUTE]) {
      const limits = create(Event_LimitsSchema, {
        presenceTtl: durationFromMs(ms),
      });
      expect(presenceTtlMs(limits)).toBe(PRESENCE_TTL);
    }
  });
});
