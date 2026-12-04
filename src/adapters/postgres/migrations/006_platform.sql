-- CP6: worker heartbeats in the shared store (R13 dead-man's switch for the worker, 14B alert 2).
-- Any API instance reads them, so worker health does not depend on which instance answers.
CREATE TABLE IF NOT EXISTS worker_heartbeats (
  worker_id   text PRIMARY KEY,
  started_at  timestamptz NOT NULL,
  beat_at     timestamptz NOT NULL,
  processed   bigint NOT NULL DEFAULT 0,
  pid         integer
);
