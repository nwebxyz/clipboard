import { Tier } from '@clipboard/proto-gen';
import { type Clock, realClock } from '../client/clock';
import type { Login, LoginUser } from '../client/login';
import type { MockServer } from './server/index';

/*
 * The mock's login: always available, and logging in is Sam after a short
 * pause, as if a pop-up opened and closed. Its token is one the mock server
 * knows (server.users.add). Nothing leaves the tab.
 */

/** The one user the mock logs in as. Logged-in limits are the free tier's. */
export const SAM: LoginUser = { id: 'sam', name: 'Sam', tier: Tier.FREE };

/** How long the "pop-up" takes, on the clock given. */
export const MOCK_LOGIN_DELAY_MS = 600;

export function createMockLogin(
  server: MockServer,
  initial: LoginUser | null,
  clock: Clock = realClock,
): Login {
  let user = initial;
  let token = user === null ? null : server.users.add(user);
  let pending: Promise<void> | undefined;
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const fn of [...listeners]) {
      fn();
    }
  };

  return {
    available: true,
    // A simulated login with no provider: Log in goes straight to it.
    providers: [],
    // No email field: the demo sends no email.
    emailLink: false,
    current: () => user,
    login() {
      if (user !== null) {
        return Promise.resolve();
      }
      pending ??= new Promise<void>((resolve) => {
        clock.setTimeout(() => {
          pending = undefined;
          user = SAM;
          token = server.users.add(SAM);
          changed();
          resolve();
        }, MOCK_LOGIN_DELAY_MS);
      });
      return pending;
    },
    sendLoginLink: () =>
      Promise.reject(new Error('The demo has no email login.')),
    logout() {
      if (user !== null) {
        user = null;
        token = null;
        changed();
      }
      return Promise.resolve();
    },
    token: () => Promise.resolve(token),
    onChange(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
  };
}
