import { parse } from 'csv-parse/sync';
const EMAIL = /^[^\s@\p{C}]+@[^\s@\p{C}]+\.[^\s@\p{C}]+$/u;
const SIS_EMAIL_WITH_UNSHIFTED_AT = /^([^\s@]+)2sis\.hust\.edu\.vn$/i;

function normalizeEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return email.length <= 254 && EMAIL.test(email) ? email : null;
}

export function normalizeAttendanceEmail(value) {
  return normalizeEmail(value.replace(SIS_EMAIL_WITH_UNSHIFTED_AT, '$1@sis.hust.edu.vn'));
}

function csv(data, required, name) {
  let headersFound = false;
  const rows = parse(data, {
    bom: true, skip_empty_lines: true, trim: true,
    columns(headers) {
      headersFound = true;
      const columns = headers.map(header => header.trim().toLowerCase());
      if (new Set(columns).size !== columns.length || !required.every(header => columns.includes(header))) {
        throw new Error(`${name} cần các cột ${required.join(', ')}. Tên cột phải duy nhất.`);
      }
      return columns;
    },
  });
  if (!headersFound || rows.length === 0) throw new Error(`${name} không có dòng dữ liệu`);
  return rows;
}

export function readRoster(courseCsv) {
  const usedEmails = new Set();
  for (const [index, row] of csv(courseCsv, ['email'], 'Danh sách khóa học').entries()) {
    const email = normalizeEmail(row.email);
    if (!email) throw new Error(`Email không hợp lệ tại bản ghi khóa học số ${index + 1}`);
    if (usedEmails.has(email)) throw new Error(`Email trùng tại bản ghi khóa học số ${index + 1}`);
    usedEmails.add(email);
  }
  return [...usedEmails];
}

export async function replaceRoster(pool, entries) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query('SELECT pg_advisory_xact_lock(448817, 1)');
    await db.query('DELETE FROM roster');
    await db.query(`
      INSERT INTO roster (email) SELECT unnest($1::text[])
    `, [entries]);
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    db.release();
  }
}
