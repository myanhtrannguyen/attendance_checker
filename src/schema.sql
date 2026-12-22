CREATE TABLE IF NOT EXISTS attendance_sessions (
  id uuid PRIMARY KEY,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_at timestamptz
);

ALTER TABLE attendance_sessions
  ADD COLUMN IF NOT EXISTS microsoft_form_url text,
  ADD COLUMN IF NOT EXISTS qr_paused_at timestamptz,
  ADD COLUMN IF NOT EXISTS qr_resumed_at timestamptz;

CREATE TABLE IF NOT EXISTS microsoft_qr_cycles (
  session_id uuid NOT NULL REFERENCES attendance_sessions(id),
  cycle_start timestamptz NOT NULL,
  attendance_code text NOT NULL CHECK (attendance_code ~ '^[A-HJ-NP-Z2-9]{6}$'),
  valid_from timestamptz NOT NULL,
  valid_until timestamptz NOT NULL,
  PRIMARY KEY (session_id, cycle_start),
  CONSTRAINT microsoft_qr_cycles_code_unique UNIQUE (session_id, attendance_code)
);

CREATE TABLE IF NOT EXISTS roster (
  email text PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS attempts (
  session_id uuid NOT NULL REFERENCES attendance_sessions(id),
  browser_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (session_id, browser_id)
);

CREATE TABLE IF NOT EXISTS attendance (
  session_id uuid NOT NULL REFERENCES attendance_sessions(id),
  browser_id uuid NOT NULL,
  full_name text NOT NULL,
  student_id text NOT NULL,
  email text NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (session_id, browser_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS attendance_session_email_idx ON attendance (session_id, email);

-- Keep identity data on existing rows and allow new rows with email only.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'roster'::regclass AND attname = 'tenant_id' AND NOT attisdropped) THEN
    ALTER TABLE roster DROP CONSTRAINT IF EXISTS roster_pkey,
      ALTER COLUMN tenant_id DROP NOT NULL, ALTER COLUMN account_id DROP NOT NULL;
    ALTER TABLE attempts ALTER COLUMN tenant_id DROP NOT NULL, ALTER COLUMN account_id DROP NOT NULL;
    ALTER TABLE attendance DROP CONSTRAINT IF EXISTS attendance_pkey,
      ALTER COLUMN tenant_id DROP NOT NULL, ALTER COLUMN account_id DROP NOT NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS attendance_export_idx ON attendance (session_id, submitted_at);
CREATE INDEX IF NOT EXISTS attendance_sessions_created_idx ON attendance_sessions (created_at DESC);
