-- CP4: per-incident autonomy (who set it and why), the agent's run + trajectory, and the kill switch.
ALTER TABLE incidents ADD COLUMN IF NOT EXISTS autonomy jsonb;
ALTER TABLE incidents ADD COLUMN IF NOT EXISTS agent jsonb;

CREATE TABLE IF NOT EXISTS agent_controls (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
