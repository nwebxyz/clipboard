import { describe, expect, test } from 'vitest';
import {
  createIpBlocklist,
  ipGroup,
  lastEntryIpResolver,
  normalizeIp,
} from './ip';

/*
 * The caller's public IP (services/api/CLAUDE.md, "Must not"): the last entry
 * of TRUSTED_IP_HEADER, else the socket address; IPv6 grouped by /64 for
 * limits; BLOCKED_IPS matching the full address.
 */

describe('normalizeIp', () => {
  test('IPv4 as is, trimmed', () => {
    expect(normalizeIp(' 203.0.113.9 ')).toBe('203.0.113.9');
  });

  test('IPv4-mapped IPv6 becomes IPv4', () => {
    expect(normalizeIp('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(normalizeIp('::FFFF:cb00:7109')).toBe('203.0.113.9');
  });

  test('IPv6 lowercased and compressed', () => {
    expect(normalizeIp('2001:DB8:0:0:0:0:0:1')).toBe('2001:db8::1');
    expect(normalizeIp('fe80::1%eth0')).toBe('fe80::1');
  });

  test('anything else is not an IP', () => {
    for (const text of [
      '',
      'unknown',
      '1.2.3.4:5678',
      '[2001:db8::1]',
      '999.1.1.1',
    ]) {
      expect(normalizeIp(text), text).toBeUndefined();
    }
  });
});

describe('ipGroup', () => {
  test('IPv4 is its own group', () => {
    expect(ipGroup('203.0.113.9')).toBe('203.0.113.9');
  });

  test('IPv6 is grouped by its /64', () => {
    expect(ipGroup('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64');
    expect(ipGroup('2001:db8::1')).toBe('2001:db8:0:0::/64');
  });
});

describe('lastEntryIpResolver', () => {
  const resolve = (
    headerValue: string | string[] | undefined,
    socket = '10.0.0.1',
  ) => lastEntryIpResolver.resolve({ headerValue, socketAddress: socket });

  test('the last entry of a list, the one the proxy in front added', () => {
    expect(resolve('198.51.100.1, 203.0.113.5')).toBe('203.0.113.5');
    expect(resolve(['1.1.1.1', '2.2.2.2'])).toBe('2.2.2.2');
    expect(resolve('2001:db8::7')).toBe('2001:db8::7');
  });

  test('a header that is not an IP falls back to the socket', () => {
    expect(resolve('unknown')).toBe('10.0.0.1');
    expect(resolve('1.2.3.4:5678')).toBe('10.0.0.1');
    expect(resolve('1.1.1.1, ')).toBe('10.0.0.1');
    expect(resolve([])).toBe('10.0.0.1');
  });

  test('no header: the socket address, normalized', () => {
    expect(resolve(undefined, '::ffff:10.0.0.1')).toBe('10.0.0.1');
  });

  test('no header and no socket address: unknown', () => {
    expect(
      lastEntryIpResolver.resolve({
        headerValue: undefined,
        socketAddress: undefined,
      }),
    ).toBeUndefined();
  });
});

describe('createIpBlocklist', () => {
  const list = createIpBlocklist([
    '198.51.100.0/24',
    '2001:db8::/48',
    '203.0.113.7',
    '2001:db9::5',
  ]);

  test('ranges and addresses match the full address', () => {
    expect(list.isBlocked('198.51.100.42')).toBe(true);
    expect(list.isBlocked('2001:db8:0:5::1')).toBe(true);
    expect(list.isBlocked('203.0.113.7')).toBe(true);
    expect(list.isBlocked('203.0.113.8')).toBe(false);
    expect(list.isBlocked('2001:db7::1')).toBe(false);
  });

  test('an IPv6 address without a prefix blocks only itself', () => {
    expect(list.isBlocked('2001:db9::5')).toBe(true);
    expect(list.isBlocked('2001:db9::6')).toBe(false);
  });

  test('an empty list blocks nothing', () => {
    expect(createIpBlocklist([]).isBlocked('203.0.113.7')).toBe(false);
  });

  test('a bad entry throws, naming it', () => {
    for (const entry of [
      '10.0.0.0/33',
      'nope',
      '2001:db8::/129',
      '10.0.0.0/x',
    ]) {
      expect(() => createIpBlocklist([entry]), entry).toThrow(
        `BLOCKED_IPS: "${entry}" is not an IP address or CIDR range`,
      );
    }
  });
});
