import { BlockList, isIPv4, isIPv6 } from 'node:net';

/*
 * The caller's public IP. It comes from TRUSTED_IP_HEADER when the API runs
 * behind a proxy that sets it, else from the socket. Limits count IPv4
 * addresses one by one and IPv6 by /64 (one home or phone gets a whole /64);
 * BLOCKED_IPS matches the full address.
 */

/** An IP in one canonical form, or undefined if `text` isn't one. */
export function normalizeIp(text: string): string | undefined {
  const value = text.trim();
  if (isIPv4(value)) {
    return value;
  }
  const withoutZone = value.split('%')[0]!;
  if (!isIPv6(withoutZone)) {
    return undefined;
  }
  const parts = hextets(withoutZone);
  if (parts.slice(0, 5).every((p) => p === 0) && parts[5] === 0xffff) {
    const [hi, lo] = [parts[6]!, parts[7]!];
    return [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff].join('.');
  }
  return compress(parts);
}

/** The key a per-IP limit counts under: an IPv4 address, or an IPv6 /64. */
export function ipGroup(ip: string): string {
  if (isIPv4(ip)) {
    return ip;
  }
  const parts = hextets(ip);
  return `${parts
    .slice(0, 4)
    .map((p) => p.toString(16))
    .join(':')}::/64`;
}

export interface ClientIpResolver {
  /**
   * The caller's IP, normalized, from the trusted header's value (undefined
   * when the header isn't configured or wasn't sent) and the socket address.
   */
  resolve(input: {
    headerValue: string | string[] | undefined;
    socketAddress: string | undefined;
  }): string | undefined;
}

/**
 * The header's last entry: in `X-Forwarded-For`, the one the proxy in front
 * of the API added (earlier ones are whatever the client sent). A header that
 * isn't an IP falls back to the socket address.
 */
export const lastEntryIpResolver: ClientIpResolver = {
  resolve({ headerValue, socketAddress }) {
    if (headerValue !== undefined) {
      const joined = Array.isArray(headerValue)
        ? headerValue.join(',')
        : headerValue;
      const last = joined.split(',').at(-1);
      const ip = last === undefined ? undefined : normalizeIp(last);
      if (ip !== undefined) {
        return ip;
      }
    }
    return socketAddress === undefined ? undefined : normalizeIp(socketAddress);
  },
};

export interface IpBlocklist {
  isBlocked(ip: string): boolean;
}

/** BLOCKED_IPS: addresses and CIDR ranges. Throws on an entry that's neither. */
export function createIpBlocklist(entries: readonly string[]): IpBlocklist {
  const list = new BlockList();
  for (const entry of entries) {
    if (!addEntry(list, entry)) {
      throw new Error(
        `BLOCKED_IPS: "${entry}" is not an IP address or CIDR range`,
      );
    }
  }
  return {
    isBlocked(ip) {
      return list.check(ip, isIPv4(ip) ? 'ipv4' : 'ipv6');
    },
  };
}

function addEntry(list: BlockList, entry: string): boolean {
  const [address, prefixText, ...rest] = entry.trim().split('/');
  if (rest.length > 0 || address === undefined) {
    return false;
  }
  const ip = normalizeIp(address);
  if (ip === undefined) {
    return false;
  }
  const family = isIPv4(ip) ? 'ipv4' : 'ipv6';
  if (prefixText === undefined) {
    list.addAddress(ip, family);
    return true;
  }
  const max = family === 'ipv4' ? 32 : 128;
  if (!/^\d+$/.test(prefixText) || Number(prefixText) > max) {
    return false;
  }
  list.addSubnet(ip, Number(prefixText), family);
  return true;
}

/** The eight 16-bit groups of a valid IPv6 address (no zone). */
function hextets(ip: string): number[] {
  let text = ip.toLowerCase();
  // An embedded IPv4 tail (::ffff:1.2.3.4) becomes two groups.
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (v4) {
    const [a, b, c, d] = v4[1]!.split('.').map(Number) as [
      number,
      number,
      number,
      number,
    ];
    text = `${text.slice(0, v4.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = text.split('::') as [string, string | undefined];
  const left = head === '' ? [] : head.split(':');
  const right = tail === undefined || tail === '' ? [] : tail.split(':');
  const zeros = tail === undefined ? 0 : 8 - left.length - right.length;
  return [...left, ...Array<string>(zeros).fill('0'), ...right].map((h) =>
    parseInt(h, 16),
  );
}

/** RFC 5952: lowercase, leading zeros dropped, the longest run of 2+ zero groups as `::`. */
function compress(parts: readonly number[]): string {
  let best = { start: -1, length: 0 };
  for (let i = 0; i < parts.length;) {
    if (parts[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < parts.length && parts[j] === 0) {
      j++;
    }
    if (j - i > best.length) {
      best = { start: i, length: j - i };
    }
    i = j;
  }
  const hex = parts.map((p) => p.toString(16));
  if (best.length < 2) {
    return hex.join(':');
  }
  const left = hex.slice(0, best.start).join(':');
  const right = hex.slice(best.start + best.length).join(':');
  return `${left}::${right}`;
}
