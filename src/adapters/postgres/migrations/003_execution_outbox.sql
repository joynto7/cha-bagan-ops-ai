-- CP3: actions, verifications and closure per incident, and the transactional outbox for the worker.
ALTER TABLE incidents ADD COLUMN IF NOT EXISTS execution jsonb;

CREATE TABLE IF NOT EXISTS outbox (
  id           bigserial PRIMARY KEY,
  kind         text NOT NULL,
  incident_id  text NOT NULL,
  job_key      text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  attempts     integer NOT NULL DEFAULT 0,
  last_error   text,
  UNIQUE (kind, job_key)
);
CREATE INDEX IF NOT EXISTS outbox_pending ON outbox (id) WHERE processed_at IS NULL;
