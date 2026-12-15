import { type User, Tier, UserSchema } from '@clipboard/proto-gen';
import { create } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { describe, expect, test } from 'vitest';
import { fromRecord, tierName, toRecord } from './records';

/*
 * How a proto message is stored in the database (proto rule 8): proto field
 * names, enums by value name, timestamps as dates.
 */

const created = new Date('2026-12-16T10:00:00.000Z');
const updated = new Date('2026-12-16T11:30:00.000Z');
const user: User = create(UserSchema, {
  id: 'u1',
  tier: Tier.PAID,
  createdAt: timestampFromDate(created),
  updatedAt: timestampFromDate(updated),
});

describe('toRecord', () => {
  test('proto field names, enum names, dates', () => {
    expect(toRecord(UserSchema, user)).toEqual({
      id: 'u1',
      tier: 'TIER_PAID',
      created_at: created,
      updated_at: updated,
    });
  });

  test('an unset message field is left out', () => {
    expect(toRecord(UserSchema, create(UserSchema, { id: 'u2' }))).toEqual({
      id: 'u2',
      tier: 'TIER_UNKNOWN',
    });
  });
});

describe('fromRecord', () => {
  test('round trip', () => {
    expect(fromRecord(UserSchema, toRecord(UserSchema, user))).toEqual(user);
  });

  test('unknown enum names and unknown fields are ignored', () => {
    const read = fromRecord(UserSchema, {
      id: 'u3',
      tier: 'TIER_GOLD',
      _id: 'u3',
      plan: 'x',
    });
    expect(read.id).toBe('u3');
    expect(read.tier).toBe(Tier.UNKNOWN);
  });

  test('a date may arrive as a string', () => {
    const read = fromRecord(UserSchema, {
      id: 'u4',
      created_at: '2026-12-16T10:00:00.000Z',
    });
    expect(read.createdAt).toEqual(timestampFromDate(created));
  });
});

describe('tierName', () => {
  test('free and paid as stored, anything else the default', () => {
    expect(tierName(Tier.FREE, 'paid')).toBe('free');
    expect(tierName(Tier.PAID, 'free')).toBe('paid');
    expect(tierName(Tier.ANONYMOUS, 'free')).toBe('free');
    expect(tierName(Tier.UNKNOWN, 'paid')).toBe('paid');
  });
});
