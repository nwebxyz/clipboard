import type { TierName } from '@clipboard/config';

/*
 * Who is calling, as the per-call pipeline worked it out. Handlers decide
 * from this only, never from raw headers.
 */

export interface CallerUser {
  readonly id: string;
  readonly email?: string;
  readonly name?: string;
  readonly picture?: string;
}

export interface PublicCaller {
  /** Absent for an anonymous caller. */
  readonly user?: CallerUser;
  readonly tier: TierName;
  /** The caller's public IP. */
  readonly clientIp: string;
  /** What per-IP limits count under: the IPv4 address, or the IPv6 /64. */
  readonly ipGroup: string;
  readonly device: { readonly id: string };
}

export interface AuthCaller extends PublicCaller {
  readonly user: CallerUser;
  readonly tier: Exclude<TierName, 'anonymous'>;
}
