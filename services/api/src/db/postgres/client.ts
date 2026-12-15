import pg from 'pg';
import { log } from '../../log';

/** A connection pool. Idle-client errors are logged, never thrown. */
export function createPool(url: string): pg.Pool {
  const pool = new pg.Pool({ connectionString: url });
  pool.on('error', (err) => {
    log.error('postgres error', { error: err.message });
  });
  return pool;
}
