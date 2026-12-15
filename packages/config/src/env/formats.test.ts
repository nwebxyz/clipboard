import { describe, expect, test } from 'vitest';
import { parseDuration, parseRate, parseSize } from './formats';

/*
 * The value formats docs/configuration.md describes: sizes in powers of 1024,
 * durations with a unit, and rates as an amount per period.
 */

describe('parseSize', () => {
  test('bytes, or a number with KB, MB or GB (powers of 1024)', () => {
    expect(parseSize('123')).toBe(123);
    expect(parseSize('8KB')).toBe(8 * 1024);
    expect(parseSize('8kb')).toBe(8 * 1024);
    expect(parseSize('10MB')).toBe(10 * 1024 ** 2);
    expect(parseSize('10GB')).toBe(10 * 1024 ** 3);
  });

  test('anything else is not a size', () => {
    for (const text of ['', '1.5GB', '-1', '10 TB', '10TB', 'GB', '0x10']) {
      expect(parseSize(text), text).toBeUndefined();
    }
  });
});

describe('parseDuration', () => {
  test('a whole number with s, m, h or d', () => {
    expect(parseDuration('30s')).toBe(30_000);
    expect(parseDuration('10m')).toBe(600_000);
    expect(parseDuration('24h')).toBe(86_400_000);
    expect(parseDuration('7d')).toBe(7 * 86_400_000);
  });

  test('anything else is not a duration', () => {
    for (const text of ['', '10', '1w', '1.5h', '0m', 'm', '-1m']) {
      expect(parseDuration(text), text).toBeUndefined();
    }
  });
});

describe('parseRate', () => {
  test('a count per period', () => {
    expect(parseRate('600/1m', 'count')).toEqual({
      amount: 600,
      period: 60_000,
    });
    expect(parseRate('100/1h', 'count')).toEqual({
      amount: 100,
      period: 3_600_000,
    });
  });

  test('a size per period, for byte limits', () => {
    expect(parseRate('10GB/1h', 'size')).toEqual({
      amount: 10 * 1024 ** 3,
      period: 3_600_000,
    });
  });

  test('anything else is not a rate', () => {
    for (const text of ['600', '0/1m', '600/', '/1m', '600/1w', '10GB/1h']) {
      expect(parseRate(text, 'count'), text).toBeUndefined();
    }
    expect(parseRate('1.5GB/1h', 'size')).toBeUndefined();
  });
});
