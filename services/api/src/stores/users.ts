import type { Tier, User } from '@clipboard/proto-gen';

/*
 * Signed-in users (account.v1.User). Only signed-in calls reach it; anonymous
 * ones never touch the database.
 */
export interface UserStore {
  /**
   * The user, made with `defaultTier` on first sight. The tier is written by
   * an external payments system afterwards; the API never changes it.
   */
  getOrCreate(userId: string, defaultTier: Tier): Promise<User>;
}
