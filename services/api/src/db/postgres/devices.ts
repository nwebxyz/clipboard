import { DeviceInfoSchema, DeviceRecordSchema } from '@clipboard/proto-gen';
import type pg from 'pg';
import type { DeviceStore } from '../../stores/devices';
import { fromRecord, toRecord } from '../../stores/records';

/** Table `devices` (migration create-devices). */
export function postgresDeviceStore(pool: pg.Pool): DeviceStore {
  const read = (row: Record<string, unknown>) =>
    fromRecord(DeviceRecordSchema, row);

  async function get(id: string) {
    const { rows } = await pool.query('SELECT * FROM devices WHERE id = $1', [
      id,
    ]);
    return rows[0] === undefined ? undefined : read(rows[0]);
  }

  return {
    get,

    async listByUser(userId) {
      const { rows } = await pool.query(
        'SELECT * FROM devices WHERE user_id = $1 ORDER BY created_at, id',
        [userId],
      );
      return rows.map(read);
    },

    async countByUser(userId) {
      const { rows } = await pool.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM devices WHERE user_id = $1',
        [userId],
      );
      return rows[0]?.n ?? 0;
    },

    async create(record) {
      const r = toRecord(DeviceRecordSchema, record);
      const { rows } = await pool.query(
        `INSERT INTO devices (id, user_id, info, signing_public_key,
           signing_algorithm, last_seen_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (id) DO NOTHING
         RETURNING *`,
        [
          r['id'],
          r['user_id'],
          JSON.stringify(r['info'] ?? {}),
          r['signing_public_key'],
          r['signing_algorithm'],
          r['last_seen_at'] ?? null,
          r['created_at'],
          r['updated_at'],
        ],
      );
      if (rows[0] !== undefined) {
        return { created: true, record: read(rows[0]) };
      }
      const stored = await get(record.id);
      if (stored === undefined) {
        throw new Error('Device missing after insert');
      }
      return { created: false, record: stored };
    },

    async refreshInfo(id, info, at) {
      const fields = toRecord(DeviceInfoSchema, info);
      const { rows } = await pool.query(
        `UPDATE devices
         SET info = info || jsonb_build_object('type', $2::text, 'os', $3::text,
               'client', $4::text),
             updated_at = $5
         WHERE id = $1 AND (info->>'type' IS DISTINCT FROM $2
           OR info->>'os' IS DISTINCT FROM $3
           OR info->>'client' IS DISTINCT FROM $4)
         RETURNING *`,
        [id, fields['type'], fields['os'], fields['client'], at],
      );
      return rows[0] === undefined ? get(id) : read(rows[0]);
    },

    async rename(userId, id, name, at) {
      const { rows } = await pool.query(
        `UPDATE devices
         SET info = jsonb_set(info, '{name}', to_jsonb($3::text)), updated_at = $4
         WHERE id = $1 AND user_id = $2
         RETURNING *`,
        [id, userId, name, at],
      );
      return rows[0] === undefined ? undefined : read(rows[0]);
    },

    async remove(userId, id) {
      const { rowCount } = await pool.query(
        'DELETE FROM devices WHERE id = $1 AND user_id = $2',
        [id, userId],
      );
      return (rowCount ?? 0) > 0;
    },

    async touchLastSeen(id, at) {
      await pool.query('UPDATE devices SET last_seen_at = $2 WHERE id = $1', [
        id,
        at,
      ]);
    },
  };
}
