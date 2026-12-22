import { readFile } from 'node:fs/promises';
import { databaseConfig } from '../src/config.js';
import { createPool } from '../src/store.js';

const pool = createPool(databaseConfig());
try {
  const schema = await readFile(new URL('../src/schema.sql', import.meta.url), 'utf8');
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query('SELECT pg_advisory_xact_lock(448817, 0)');
    await db.query(schema);
    await db.query('COMMIT');
    console.log('Đã chuẩn bị cơ sở dữ liệu.');
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    db.release();
  }
} finally {
  await pool.end();
}
