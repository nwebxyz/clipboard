import { create } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { UserSchema } from '@clipboard/proto-gen';
import type pg from 'pg';
import { fromRecord, toRecord } from '../../stores/records';
import type { UserStore } from '../../stores/users';

export function postgresUserStore(pool: pg.Pool): UserStore {
  return {
    async getOrCreate(userId, defaultTier) {
      const now = timestampFromDate(new Date());
      const record = toRecord(
        UserSchema,
        create(UserSchema, {
          id: userId,
          tier: defaultTier,
          createdAt: now,
          updatedAt: now,
        }),
      );
      // One round trip: the new row, or the existing one.
      const { rows } = await pool.query(
        `WITH ins AS (
           INSERT INTO users (id, tier, created_at, updated_at)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (id) DO NOTHING
           RETURNING *
         )
         SELECT * FROM ins
         UNION ALL
         SELECT * FROM users WHERE id = $1
         LIMIT 1`,
        [
          record['id'],
          record['tier'],
          record['created_at'],
          record['updated_at'],
        ],
      );
      let row = rows[0];
      if (row === undefined) {
        // Another call inserted it after this statement's snapshot was taken.
        ({
          rows: [row],
        } = await pool.query('SELECT * FROM users WHERE id = $1', [userId]));
      }
      if (row === undefined) {
        throw new Error('User missing after insert');
      }
      return fromRecord(UserSchema, row);
    },
  };
}
