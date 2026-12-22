import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';

const attendanceCodeAlphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function createPool(config) {
  const pool = new pg.Pool(config);
  pool.on('error', error => console.error('PostgreSQL pool:', error.code || error.name));
  return pool;
}

export function createStore(pool) {
  async function stopQr(id, closeSession) {
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      const { rows: [session] } = await db.query(closeSession ? `
        UPDATE attendance_sessions SET closed_at = clock_timestamp()
        WHERE id = $1 AND closed_at IS NULL
        RETURNING closed_at AS stopped_at, microsoft_form_url
      ` : `
        UPDATE attendance_sessions SET qr_paused_at = clock_timestamp()
        WHERE id = $1 AND closed_at IS NULL AND qr_paused_at IS NULL
        RETURNING qr_paused_at AS stopped_at, microsoft_form_url
      `, [id]);
      if (session?.microsoft_form_url) {
        await db.query(`
          UPDATE microsoft_qr_cycles
          SET valid_until = greatest(valid_from, $2::timestamptz)
          WHERE session_id = $1 AND valid_until > $2
        `, [id, session.stopped_at]);
      }
      await db.query('COMMIT');
    } catch (error) {
      await db.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      db.release();
    }
  }

  return {
    async sessions() {
      const { rows } = await pool.query(`
        SELECT id, title, created_at, closed_at, microsoft_form_url, qr_paused_at FROM attendance_sessions
        ORDER BY created_at DESC LIMIT 100
      `);
      return rows;
    },

    async session(id) {
      const { rows } = await pool.query(`
        SELECT id, title, created_at, closed_at, microsoft_form_url, qr_paused_at, qr_resumed_at
        FROM attendance_sessions WHERE id = $1
      `, [id]);
      return rows[0];
    },

    async open(title, microsoftFormUrl = null) {
      const id = randomUUID();
      await pool.query(`
        INSERT INTO attendance_sessions (id, title, microsoft_form_url) VALUES ($1, $2, $3)
      `, [id, title, microsoftFormUrl]);
      return id;
    },

    close: id => stopQr(id, true),

    pauseQr: id => stopQr(id, false),

    async resumeQr(id) {
      await pool.query(`
        UPDATE attendance_sessions
        SET qr_paused_at = NULL,
          qr_resumed_at = greatest(date_trunc('milliseconds', clock_timestamp()),
            date_trunc('milliseconds', coalesce(qr_resumed_at, created_at)) + interval '1 millisecond')
        WHERE id = $1 AND closed_at IS NULL AND qr_paused_at IS NOT NULL
      `, [id]);
    },

    async microsoftCycle(id, { epoch, starts, expires }) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const code = Array.from(randomBytes(6), byte => attendanceCodeAlphabet[byte & 31]).join('');
        try {
          const { rows: [cycle] } = await pool.query(`
            WITH active AS (
              SELECT id FROM attendance_sessions
              WHERE id = $1 AND closed_at IS NULL AND qr_paused_at IS NULL AND microsoft_form_url IS NOT NULL
                AND date_trunc('milliseconds', coalesce(qr_resumed_at, created_at)) = $2::timestamptz
                AND clock_timestamp() < $4::timestamptz
              FOR SHARE
            )
            INSERT INTO microsoft_qr_cycles (session_id, cycle_start, valid_from, valid_until, attendance_code)
            SELECT id, $3, least(clock_timestamp(), $4), $4, $5 FROM active
            ON CONFLICT (session_id, cycle_start) DO UPDATE SET attendance_code = microsoft_qr_cycles.attendance_code
            RETURNING attendance_code
          `, [id, new Date(epoch), new Date(starts), new Date(expires), code]);
          return cycle;
        } catch (error) {
          if (error.constraint !== 'microsoft_qr_cycles_code_unique') throw error;
        }
      }
      throw new Error('Không thể tạo mã điểm danh duy nhất');
    },

    async microsoftCodes(id) {
      const { rows } = await pool.query(`
        SELECT attendance_code, valid_from, valid_until
        FROM microsoft_qr_cycles WHERE session_id = $1 ORDER BY cycle_start
      `, [id]);
      return rows;
    },

    async formState(id, browser) {
      const { rows } = await pool.query(`
        SELECT s.title, s.closed_at, s.qr_paused_at, s.qr_resumed_at, a.expires_at, p.submitted_at
        FROM attendance_sessions s
        LEFT JOIN attempts a ON (a.session_id, a.browser_id) = (s.id, $2)
        LEFT JOIN attendance p ON (p.session_id, p.browser_id) = (s.id, $2)
        WHERE s.id = $1 AND s.microsoft_form_url IS NULL
      `, [id, browser]);
      return rows[0];
    },

    async startAttempt(id, browser, expiresAt, epoch) {
      const { rows } = await pool.query(`
        INSERT INTO attempts (session_id, browser_id, expires_at)
        SELECT id, $2, $3::timestamptz FROM attendance_sessions
        WHERE id = $1 AND closed_at IS NULL AND microsoft_form_url IS NULL AND qr_paused_at IS NULL
          AND qr_resumed_at IS NOT DISTINCT FROM $4::timestamptz AND $3::timestamptz > clock_timestamp()
        FOR SHARE
        ON CONFLICT (session_id, browser_id) DO UPDATE SET expires_at = EXCLUDED.expires_at
        WHERE EXCLUDED.expires_at > clock_timestamp()
        RETURNING expires_at
      `, [id, browser, expiresAt, epoch === undefined ? null : new Date(epoch)]);
      return rows[0];
    },

    async submit(id, browser, { email, fullName, studentId }, receivedAt, epoch) {
      const db = await pool.connect();
      try {
        await db.query('BEGIN');
        const { rows: [session] } = await db.query(`
          SELECT closed_at, qr_paused_at, qr_resumed_at
          FROM attendance_sessions WHERE id = $1 AND microsoft_form_url IS NULL FOR SHARE
        `, [id]);
        const currentEpoch = session?.qr_resumed_at?.getTime();
        if (session && !session.closed_at && !session.qr_paused_at && currentEpoch === epoch) {
          const { rowCount } = await db.query(`
            INSERT INTO attendance (session_id, browser_id, full_name, student_id, email, submitted_at)
            SELECT a.session_id, a.browser_id, $4, $5, r.email, $6::timestamptz
            FROM attempts a CROSS JOIN roster r
            WHERE (a.session_id, a.browser_id) = ($1, $2) AND r.email = $3
              AND a.expires_at > $6::timestamptz
            ON CONFLICT DO NOTHING
          `, [id, browser, email, fullName, studentId, receivedAt]);
          if (rowCount === 1) {
            await db.query('COMMIT');
            return 'saved';
          }
        }
        const { rows: [state] } = await db.query(`
          SELECT
            EXISTS (SELECT 1 FROM attendance WHERE (session_id, browser_id) = ($1, $2)) AS saved,
            EXISTS (SELECT 1 FROM attempts WHERE (session_id, browser_id) = ($1, $2)
              AND expires_at > $4::timestamptz) AS active,
            EXISTS (SELECT 1 FROM roster WHERE email = $3) AS allowed
        `, [id, browser, email, receivedAt]);
        await db.query('COMMIT');
        if (state.saved) return 'saved';
        if (!session || session.closed_at) return 'unavailable';
        if (session.qr_paused_at) return 'paused';
        if (currentEpoch !== epoch) return 'expired';
        if (!state.active) return 'unavailable';
        return state.allowed ? 'duplicate' : 'not-allowed';
      } catch (error) {
        await db.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        db.release();
      }
    },

    async results(id) {
      const { rows } = await pool.query(`
        SELECT full_name, student_id, email, submitted_at FROM attendance
        WHERE session_id = $1 ORDER BY submitted_at, browser_id
      `, [id]);
      return rows;
    },
  };
}
