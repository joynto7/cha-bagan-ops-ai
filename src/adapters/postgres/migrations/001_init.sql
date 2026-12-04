-- Observations are stored once per scenario/reading; every recompute reads them back from here.
CREATE TABLE IF NOT EXISTS observation_sets (
  scenario_id text NOT NULL,
  reading     text NOT NULL,
  ingested_at timestamptz NOT NULL DEFAULT now(),
  payload     jsonb NOT NULL,
  PRIMARY KEY (scenario_id, reading)
);

-- Current-state projection of each incident (CQRS read side).
CREATE TABLE IF NOT EXISTS incidents (
  id          text PRIMARY KEY,
  scenario_id text NOT NULL,
  reading     text NOT NULL,
  summary     text NOT NULL,
  status      text NOT NULL,
  severity    text NOT NULL,
  detected_at timestamptz NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  assessment  jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS incidents_scenario ON incidents (scenario_id, reading);

-- Append-only history (event store). Updates and deletes are rejected by trigger.
CREATE TABLE IF NOT EXISTS history_events (
  seq       bigserial PRIMARY KEY,
  id        text NOT NULL UNIQUE,
  entity_id text NOT NULL,
  type      text NOT NULL,
  actor     jsonb NOT NULL,
  ts        timestamptz NOT NULL,
  note      text NOT NULL,
  before    jsonb,
  after     jsonb
);
CREATE INDEX IF NOT EXISTS history_events_entity ON history_events (entity_id, seq);

CREATE OR REPLACE FUNCTION history_events_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'history_events is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS history_events_no_change ON history_events;
CREATE TRIGGER history_events_no_change BEFORE UPDATE OR DELETE ON history_events
  FOR EACH ROW EXECUTE FUNCTION history_events_append_only();

-- Idempotency registry shared by every API instance (R17).
CREATE TABLE IF NOT EXISTS idempotency_keys (
  key        text PRIMARY KEY,
  outcome    jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
